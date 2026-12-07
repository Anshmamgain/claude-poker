'use strict';
const { newDeck, shuffle } = require('../cards');

// Shared plumbing for every game: seats, turn order, timers, side pots, payouts.
class BaseHand {
  constructor(room, { players, dealerSeat, variant }) {
    this.room = room;
    this.variant = variant;
    this.dealerSeat = dealerSeat;
    this.deck = shuffle(newDeck());
    // players arrive sorted by seat; each has { id, name, seat, stack }
    this.ps = players.map((p) => ({
      id: p.id, name: p.name, seat: p.seat, stack: p.stack, startStack: p.stack,
      cards: [], contrib: 0, folded: false, allIn: false, lastAction: null, revealed: false,
    }));
    this.dealerIdx = Math.max(0, this.ps.findIndex((p) => p.seat === dealerSeat));
    this.toAct = -1;
    this.deadline = null;
    this.timer = null;
    this.ended = false;
    this.result = null;
    this.timedOut = new Set();
    this.log = [];
  }

  get turnTime() { return this.room.settings.turnTime; }

  player(id) { return this.ps.find((p) => p.id === id); }
  idxOf(id) { return this.ps.findIndex((p) => p.id === id); }
  next(i) { return (i + 1) % this.ps.length; }
  active() { return this.ps.filter((p) => !p.folded); }
  canAct() { return this.ps.filter((p) => !p.folded && !p.allIn); }
  hasPlayer(id) { return this.ps.some((p) => p.id === id); }

  // First player from index `from` (inclusive) matching pred, walking clockwise.
  findFrom(from, pred) {
    for (let k = 0; k < this.ps.length; k++) {
      const i = (from + k) % this.ps.length;
      if (pred(this.ps[i])) return i;
    }
    return -1;
  }

  pay(p, amount) {
    const amt = Math.max(0, Math.min(amount, p.stack));
    p.stack -= amt;
    p.contrib += amt;
    if (p.stack === 0) p.allIn = true;
    return amt;
  }

  deal(n) { return this.deck.splice(0, n); }

  note(text) { this.room.addLog(text); }

  // ---- timers -------------------------------------------------------------
  // A timer is data (a deadline plus what happens then), so a hand can be saved and picked up later.
  // On a long-running server a setTimeout fires it. In serverless mode (room.lazy) the next request
  // that arrives after the deadline fires it through room.advance().
  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
    this.expire = null;
  }

  startTimer(seconds, kind, arg) {
    this.clearTimer();
    if (!seconds || seconds <= 0) return;
    this.deadline = Date.now() + seconds * 1000;
    this.expire = { kind, arg };
    if (this.room.lazy) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.fireExpire();
      this.room.broadcast();
    }, seconds * 1000);
  }

  fireExpire() {
    const e = this.expire;
    this.clearTimer();
    if (this.ended || !e) return;
    try { this.onExpire(e.kind, e.arg); } catch (err) { console.error('timer error', err); }
  }

  onExpire(kind, arg) {
    if (kind === 'turn') this.onTimeout(arg);
    else if (kind === 'sideshow') this.resolveSideShow(false);
  }

  later(ms, kind) {
    if (!ms) { this.runStep(kind); return; }
    const step = { at: Date.now() + ms, kind };
    (this.steps ||= []).push(step);
    if (this.room.lazy) return;
    const t = setTimeout(() => {
      this.pending.delete(t);
      if (this.destroyed) return;
      this.steps = this.steps.filter((s) => s !== step);
      try { this.runStep(kind); } catch (e) { console.error('delayed step error', e); }
      this.room.broadcast();
    }, ms);
    (this.pending ||= new Set()).add(t);
  }

  // Serverless mode: run the steps and the timer that are due by `now`. Returns true if anything ran.
  runDue(now) {
    if (this.destroyed) return false;
    if (this.steps && this.steps.length && this.steps[0].at <= now) {
      const s = this.steps.shift();
      try { this.runStep(s.kind); } catch (e) { console.error('delayed step error', e); }
      return true;
    }
    if (!this.ended && this.deadline && this.deadline <= now) { this.fireExpire(); return true; }
    return false;
  }

  dueAt() {
    const t = [];
    if (this.steps && this.steps.length) t.push(this.steps[0].at);
    if (!this.ended && this.deadline) t.push(this.deadline);
    return t.length ? Math.min(...t) : null;
  }

  destroy() {
    this.destroyed = true;
    this.clearTimer();
    this.steps = [];
    if (this.pending) for (const t of this.pending) clearTimeout(t);
  }

  // ---- pots ---------------------------------------------------------------
  // Layered side pots from total contributions. Folded money stays in, but folded players can't win.
  buildPots() {
    const levels = [...new Set(this.ps.filter((p) => !p.folded && p.contrib > 0).map((p) => p.contrib))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const lvl of levels) {
      let amount = 0;
      for (const p of this.ps) amount += Math.max(0, Math.min(p.contrib, lvl) - prev);
      const eligible = this.ps.filter((p) => !p.folded && p.contrib >= lvl).map((p) => p.id);
      if (amount > 0) pots.push({ amount, eligible });
      prev = lvl;
    }
    // Anything above the highest live contribution (shouldn't happen once uncalled bets are returned).
    let extra = 0;
    for (const p of this.ps) extra += Math.max(0, p.contrib - prev);
    if (extra > 0) {
      if (pots.length) pots[pots.length - 1].amount += extra;
      else pots.push({ amount: extra, eligible: this.active().map((p) => p.id) });
    }
    return pots;
  }

  totalPot() { return this.ps.reduce((s, p) => s + p.contrib, 0); }

  // hands: Map id -> { power, name, best? }. Splits each pot among the strongest eligible hands.
  distribute(hands) {
    const pots = this.buildPots();
    const awards = new Map();
    const order = []; // seat order starting left of the dealer, for odd chips
    for (let k = 1; k <= this.ps.length; k++) order.push(this.ps[(this.dealerIdx + k) % this.ps.length].id);
    const potResults = [];
    for (const pot of pots) {
      const contenders = pot.eligible.filter((id) => hands.has(id));
      if (!contenders.length) continue;
      let best = -Infinity;
      for (const id of contenders) best = Math.max(best, hands.get(id).power);
      const winners = contenders.filter((id) => hands.get(id).power === best)
        .sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const share = Math.floor(pot.amount / winners.length);
      let odd = pot.amount - share * winners.length;
      for (const id of winners) {
        const amt = share + (odd > 0 ? 1 : 0);
        if (odd > 0) odd--;
        awards.set(id, (awards.get(id) || 0) + amt);
      }
      potResults.push({ amount: pot.amount, winners });
    }
    for (const [id, amt] of awards) this.player(id).stack += amt;
    return { awards, potResults };
  }

  // splitter(contenders) -> [{ weight, ids }]: each pot is cut into weighted parts, each part split among its ids.
  distributeParts(splitter) {
    const pots = this.buildPots();
    const awards = new Map();
    const order = [];
    for (let k = 1; k <= this.ps.length; k++) order.push(this.ps[(this.dealerIdx + k) % this.ps.length].id);
    const potResults = [];
    for (const pot of pots) {
      const contenders = pot.eligible.filter((id) => { const p = this.player(id); return p && !p.folded; });
      if (!contenders.length) continue;
      const parts = splitter(contenders).filter((pt) => pt.ids.length);
      const W = parts.reduce((s, pt) => s + pt.weight, 0);
      let given = 0;
      const amts = parts.map((pt) => { const a = Math.floor((pot.amount * pt.weight) / W); given += a; return a; });
      for (let i = 0, left = pot.amount - given; left > 0; i = (i + 1) % amts.length, left--) amts[i] += 1;
      parts.forEach((pt, i) => {
        const ids = pt.ids.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b));
        const share = Math.floor(amts[i] / ids.length);
        let odd = amts[i] - share * ids.length;
        for (const id of ids) {
          const amt = share + (odd > 0 ? 1 : 0);
          if (odd > 0) odd--;
          awards.set(id, (awards.get(id) || 0) + amt);
        }
      });
      potResults.push({ amount: pot.amount, winners: [...new Set(parts.flatMap((pt) => pt.ids))] });
    }
    for (const [id, amt] of awards) this.player(id).stack += amt;
    return { awards, potResults };
  }

  finish(result) {
    this.clearTimer();
    this.toAct = -1;
    this.ended = true;
    this.result = result;
    this.room.onHandEnd(this);
  }

  // Common pieces of every view.
  baseView(viewerId) {
    const me = this.player(viewerId);
    return {
      variant: this.variant,
      dealerSeat: this.dealerSeat,
      toActId: this.toAct >= 0 ? this.ps[this.toAct].id : null,
      deadline: this.deadline,
      ended: this.ended,
      result: this.result,
      inHand: !!me,
    };
  }

  // Players who won uncontested may flash their cards once the hand is over.
  reveal(id) {
    const p = this.player(id);
    if (!p || !this.ended) return 'Nothing to show right now';
    p.revealed = true;
    this.note(`${p.name} shows ${p.cards.join(' ')}`);
    return null;
  }
}

module.exports = { BaseHand };
