'use strict';
// Equity by simulation, plus a plain fallback strategy for when the voice model is off or slow.
const { newDeck } = require('../cards');
const { bestHoldem, bestOmaha } = require('../eval-poker');
const { evaluate } = require('../eval-teenpatti');

function sample(pool, n) {
  // partial Fisher-Yates on a copy: n random cards from pool
  const a = pool.slice();
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(Math.random() * (a.length - i));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a.slice(0, n);
}

// Chance this hand wins against `opponents` random hands (ties count half). Null if we can't know.
function equity(view, iters) {
  const h = view.hand;
  if (!h || !h.me || !h.me.cards) return null;
  const mine = h.me.cards;
  const opponents = h.players.filter((p) => p.id !== view.me && !p.folded).length;
  if (!opponents) return 1;
  if (h.kind === 'flop') {
    const omaha = h.variant === 'omaha';
    const holeN = omaha ? 4 : 2;
    const best = omaha ? bestOmaha : bestHoldem;
    const board = h.board;
    const known = new Set([...mine, ...board]);
    const pool = newDeck().filter((c) => !known.has(c));
    const need = 5 - board.length;
    const n = iters || (omaha ? 500 : 1200);
    let score = 0;
    for (let k = 0; k < n; k++) {
      const draw = sample(pool, need + opponents * holeN);
      const full = board.concat(draw.slice(0, need));
      const me = best(mine, full).score;
      let bestOpp = -1; let ties = 0;
      for (let o = 0; o < opponents; o++) {
        const hole = draw.slice(need + o * holeN, need + (o + 1) * holeN);
        const s = best(hole, full).score;
        if (s > bestOpp) { bestOpp = s; ties = 0; }
        if (s === bestOpp) ties += 1;
      }
      if (me > bestOpp) score += 1;
      else if (me === bestOpp) score += 1 / (ties + 1);
    }
    return score / n;
  }
  // Teen Patti family
  const known = new Set(mine);
  const pool = newDeck().filter((c) => !known.has(c));
  const n = iters || (h.variant === 'ak47' ? 300 : 1500);
  const me = evaluate(mine, h.variant).power;
  let score = 0;
  for (let k = 0; k < n; k++) {
    const draw = sample(pool, opponents * 3);
    let bestOpp = -Infinity; let ties = 0;
    for (let o = 0; o < opponents; o++) {
      const s = evaluate(draw.slice(o * 3, o * 3 + 3), h.variant).power;
      if (s > bestOpp) { bestOpp = s; ties = 0; }
      if (s === bestOpp) ties += 1;
    }
    if (me > bestOpp) score += 1;
    else if (me === bestOpp) score += 1 / (ties + 1);
  }
  return score / n;
}

// One line of numbers to help the voice model decide.
function hint(view, eq) {
  const h = view.hand;
  if (!h || !h.me || !h.me.legal) return '';
  const L = h.me.legal;
  const parts = [];
  const opp = h.players.filter((p) => p.id !== view.me && !p.folded).length;
  if (eq === null) parts.push('You have not looked at your cards, so your strength is unknown.');
  else parts.push(`Your chance to win against ${opp} random hand${opp > 1 ? 's' : ''}: about ${Math.round(eq * 100)}%. Real opponents are stronger than random when they bet big.`);
  if (h.kind === 'flop' && L.toCall > 0) {
    const need = L.toCall / (L.pot + L.toCall);
    parts.push(`Calling ${L.toCall} into a pot of ${L.pot} needs ${Math.round(need * 100)}% to break even.`);
  }
  if (h.kind === 'teenpatti' && L.canChaal) parts.push(`Chaal costs ${L.chaal} into a pot of ${h.totalPot}.`);
  return parts.join(' ');
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

// A sensible default move.
function decide(view, eq) {
  const h = view.hand;
  if (h.me.sideShowRequest) return { type: 'sideshow-reply', accept: (eq ?? 0.5) >= 0.55 };
  const L = h.me.legal;
  if (h.kind === 'flop') {
    const e = eq ?? 0.5;
    const pot = L.pot;
    if (L.toCall === 0) {
      if (L.canRaise && e > 0.62) return { type: 'raise', amount: clamp(L.bet + pot * (e > 0.8 ? 0.75 : 0.5), L.minRaiseTo, L.maxRaiseTo) };
      return { type: 'check' };
    }
    const need = L.toCall / (pot + L.toCall);
    if (L.canRaise && e > 0.78) return { type: 'raise', amount: clamp(h.currentBet * 2 + pot * 0.5, L.minRaiseTo, L.maxRaiseTo) };
    if (e >= need + 0.04) return { type: 'call' };
    if (L.toCall <= L.bigBlind && e > 0.3) return { type: 'call' };
    return { type: 'fold' };
  }
  if (!L.seen) return { type: 'see' };
  const e = eq ?? 0.5;
  if (L.canShow && e > 0.55) return { type: 'show' };
  if (L.canRaise && e > 0.75) return { type: 'raise' };
  if (L.canChaal && e > 0.42) return { type: 'chaal' };
  if (L.allIn && e > 0.5) return { type: 'allin' };
  if (L.canShow && e > 0.4) return { type: 'show' };
  return { type: 'pack' };
}

module.exports = { equity, hint, decide };
