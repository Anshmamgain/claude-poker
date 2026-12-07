'use strict';
// No-Limit Hold'em, Pot-Limit Omaha, 3 River Omaha and Teen Patti Poker.
// 3 River Omaha: 6 cards dealt as 3 pairs, one pair per river. Shared flop and turn, three rivers, each its own Omaha.
// Teen Patti Poker: 5 cards, a betting round, then the turn card opens as the joker (its rank and both neighbours), a last round.
//   Best Teen Patti hand (3 of your 5, jokers wild) and best poker hand (your 5) each win half; win both and take it all.
const { BaseHand } = require('./base');
const { bestHoldem, bestOmaha, eval5, nameOf: pokerName, CAT } = require('../eval-poker');
const { bestTeenPatti, jokerRanks } = require('../eval-teenpatti');

const STREETS = ['preflop', 'flop', 'turn', 'river'];

class FlopHand extends BaseHand {
  constructor(room, opts) {
    super(room, opts);
    this.kind = 'flop';
    this.sb = opts.sb;
    this.bb = opts.bb;
    this.omaha3 = opts.variant === 'omaha3';
    this.tpp = opts.variant === 'tppoker';
    this.potLimit = opts.variant === 'omaha' || this.omaha3;
    this.holeCount = this.omaha3 ? 6 : this.tpp ? 5 : opts.variant === 'omaha' ? 4 : 2;
    this.lastStreet = this.tpp ? 'turn' : 'river';
    this.jokerRanks = null;
    this.board = [];
    this.rivers = [];
    this.street = 'preflop';
    this.currentBet = 0;
    this.minRaise = this.bb;
    this.runningOut = false;
    for (const p of this.ps) Object.assign(p, { bet: 0, acted: false, needsAction: false });
  }

  evalHand(p) {
    if (this.omaha3) {
      const hs = [0, 1, 2].map((r) => bestOmaha(p.cards.slice(r * 2, r * 2 + 2), this.rivers.length ? this.board.concat([this.rivers[r]]) : this.board));
      return { score: Math.max(...hs.map((h) => h.score)), boards: hs, name: hs.map((h, i) => `R${i + 1} ${h.cat >= 0 ? CAT[h.cat] : h.name}`).join(', ') };
    }
    if (this.tpp) {
      const tp = bestTeenPatti(p.cards, this.jokerRanks || new Set());
      const pk = eval5(p.cards);
      pk.name = pokerName(pk);
      return { score: pk.score, tp, poker: pk, name: `${tp.name} + ${pk.name}` };
    }
    return this.variant === 'omaha' ? bestOmaha(p.cards, this.board) : bestHoldem(p.cards, this.board);
  }

  start() {
    const n = this.ps.length;
    let sbIdx; let bbIdx;
    if (n === 2) { sbIdx = this.dealerIdx; bbIdx = this.next(sbIdx); } // heads-up: button posts the small blind
    else { sbIdx = this.next(this.dealerIdx); bbIdx = this.next(sbIdx); }
    this.sbSeat = this.ps[sbIdx].seat;
    this.bbSeat = this.ps[bbIdx].seat;
    this.post(this.ps[sbIdx], this.sb, 'Small blind');
    this.post(this.ps[bbIdx], this.bb, 'Big blind');
    for (let c = 0; c < this.holeCount; c++) {
      for (let k = 1; k <= n; k++) this.ps[(this.dealerIdx + k) % n].cards.push(this.deal(1)[0]);
    }
    this.currentBet = this.bb;
    this.minRaise = this.bb;
    for (const p of this.canAct()) { p.needsAction = true; p.acted = false; }
    this.toAct = this.findFrom(this.next(bbIdx), (p) => !p.folded && !p.allIn);
    this.continueRound();
  }

  post(p, amount, label) {
    const amt = this.pay(p, amount);
    p.bet += amt;
    p.lastAction = `${label} ${amt}`;
  }

  // ---- actions ------------------------------------------------------------
  legal(p) {
    const toCall = Math.max(0, this.currentBet - p.bet);
    const maxTo = p.bet + p.stack;
    let raiseMax = maxTo;
    if (this.potLimit) {
      const potNow = this.totalPot(); // includes all bets on the table
      raiseMax = Math.min(maxTo, this.currentBet + potNow + toCall);
    }
    const minTo = Math.min(this.currentBet + this.minRaise, maxTo);
    const othersCanRespond = this.ps.some((o) => o !== p && !o.folded && !o.allIn);
    const reopened = !p.acted;
    const canRaise = maxTo > this.currentBet && reopened && othersCanRespond && toCall < p.stack;
    return {
      canCheck: toCall === 0,
      toCall: Math.min(toCall, p.stack),
      canRaise,
      minRaiseTo: canRaise ? minTo : 0,
      maxRaiseTo: canRaise ? Math.max(minTo, raiseMax) : 0,
      pot: this.totalPot(),
      bet: p.bet,
      stack: p.stack,
      bigBlind: this.bb,
      potLimit: this.potLimit,
    };
  }

  act(id, action) {
    if (this.ended || this.runningOut) return 'Hand is not taking actions right now';
    const i = this.idxOf(id);
    if (i < 0) return 'You are not in this hand';
    if (i !== this.toAct) return 'Not your turn';
    const p = this.ps[i];
    const L = this.legal(p);
    const type = action.type;

    if (type === 'fold') {
      p.folded = true;
      p.lastAction = 'Fold';
    } else if (type === 'check') {
      if (!L.canCheck) return 'You cannot check, there is a bet to call';
      p.lastAction = 'Check';
    } else if (type === 'call') {
      if (L.canCheck) { p.lastAction = 'Check'; } else {
        const amt = this.pay(p, L.toCall);
        p.bet += amt;
        p.lastAction = p.allIn ? `All-in ${p.bet}` : `Call ${amt}`;
      }
    } else if (type === 'raise' || type === 'allin') {
      let to = type === 'allin' ? p.bet + p.stack : Math.floor(Number(action.amount));
      if (!Number.isFinite(to)) return 'Enter a raise amount';
      if (type === 'allin' && to <= this.currentBet) {
        // All-in for a call amount or less.
        const amt = this.pay(p, p.stack);
        p.bet += amt;
        p.lastAction = `All-in ${p.bet}`;
        return this.afterAction(p);
      }
      if (!L.canRaise) return 'Raising is not allowed here, you can call or fold';
      const allInTo = p.bet + p.stack;
      if (to > L.maxRaiseTo) {
        if (this.potLimit && type === 'allin') to = L.maxRaiseTo;
        else return `Max raise is ${L.maxRaiseTo}`;
      }
      if (to < L.minRaiseTo && to !== allInTo) return `Min raise is to ${L.minRaiseTo}`;
      const prevBet = this.currentBet;
      const amt = this.pay(p, to - p.bet);
      p.bet += amt;
      const raiseSize = p.bet - this.currentBet;
      if (raiseSize >= this.minRaise) {
        this.minRaise = raiseSize;
        for (const o of this.ps) if (o !== p && !o.folded && !o.allIn) { o.needsAction = true; o.acted = false; }
      } else if (raiseSize > 0) {
        // Short all-in: everyone must respond, but it doesn't re-open raising for those who acted.
        for (const o of this.ps) if (o !== p && !o.folded && !o.allIn) o.needsAction = true;
      }
      this.currentBet = Math.max(this.currentBet, p.bet);
      p.lastAction = p.allIn ? `All-in ${p.bet}` : (prevBet === 0 ? `Bet ${p.bet}` : `Raise to ${p.bet}`);
    } else {
      return 'Unknown action';
    }
    return this.afterAction(p);
  }

  afterAction(p) {
    p.acted = true;
    p.needsAction = false;
    this.clearTimer();
    this.continueRound();
    return null;
  }

  // Decide who acts next or close the betting round.
  continueRound() {
    if (this.active().length === 1) return this.winUncontested();
    const can = this.canAct();
    const maxBet = Math.max(...this.ps.map((p) => p.bet));
    // A lone player who can still act and already matches the bet has nobody to play against.
    if (can.length === 1 && can[0].bet >= maxBet) return this.endStreet();
    if (can.length === 0) return this.endStreet();
    const start = this.toAct < 0 ? 0 : this.toAct;
    const nxt = this.findFrom(start, (p) => !p.folded && !p.allIn && p.needsAction);
    if (nxt < 0) return this.endStreet();
    this.toAct = nxt;
    const cur = this.ps[nxt];
    this.startTimer(this.turnTime, 'turn', cur.id);
  }

  onTimeout(id) {
    const p = this.player(id);
    if (!p || this.ps[this.toAct] !== p) return;
    this.timedOut.add(id);
    const L = this.legal(p);
    this.act(id, { type: L.canCheck ? 'check' : 'fold' });
    this.note(`${p.name} ran out of time`);
  }

  returnUncalled() {
    const sorted = this.ps.map((p) => p.bet).sort((a, b) => b - a);
    const top = sorted[0]; const second = sorted[1] || 0;
    if (top > second) {
      const p = this.ps.find((x) => x.bet === top);
      const diff = top - second;
      p.bet -= diff; p.contrib -= diff; p.stack += diff;
      if (p.stack > 0) p.allIn = false;
    }
  }

  endStreet() {
    this.clearTimer();
    this.returnUncalled();
    for (const p of this.ps) p.bet = 0;
    this.currentBet = 0;
    this.minRaise = this.bb;
    if (this.street === this.lastStreet) return this.showdown();
    if (this.canAct().length <= 1) return this.runOut();
    this.dealStreet();
    for (const p of this.ps) {
      p.acted = false;
      p.needsAction = !p.folded && !p.allIn;
      if (!p.folded && !p.allIn) p.lastAction = null;
    }
    this.toAct = this.findFrom(this.next(this.dealerIdx), (p) => !p.folded && !p.allIn);
    this.continueRound();
  }

  dealStreet() {
    if (this.tpp) {
      this.street = 'turn';
      this.deal(1); // burn
      this.board = this.deal(1);
      this.jokerRanks = jokerRanks(this.board[0]);
      return;
    }
    const i = STREETS.indexOf(this.street);
    this.street = STREETS[i + 1];
    if (this.omaha3 && this.street === 'river') {
      if (this.deck.length >= 4) this.deal(1); // burn when the deck allows it
      this.rivers = this.deal(3);
      return;
    }
    this.deal(1); // burn
    this.board.push(...this.deal(this.street === 'flop' ? 3 : 1));
  }

  // Everyone is all-in (or only one can act): turn the cards over and deal it out slowly.
  runOut() {
    this.runningOut = true;
    this.toAct = -1;
    for (const p of this.active()) p.revealed = true;
    this.later(this.room.timing.runout, 'runout');
  }

  runStep(kind) {
    if (kind !== 'runout') return;
    if (this.street === this.lastStreet) { this.runningOut = false; this.showdown(); return; }
    this.dealStreet();
    this.later(this.room.timing.runout, 'runout');
  }

  winUncontested() {
    this.clearTimer();
    this.returnUncalled();
    for (const p of this.ps) p.bet = 0;
    const w = this.active()[0];
    const amount = this.totalPot();
    w.stack += amount;
    this.note(`${w.name} wins ${amount}`);
    this.finish({ uncontested: true, winners: [{ id: w.id, amount }], message: `${w.name} wins ${amount}` });
  }

  // 3 River Omaha: win 2 rivers outright and you take the pot; otherwise each river is a third.
  showdown3() {
    this.clearTimer();
    this.toAct = -1;
    const hands = new Map();
    for (const p of this.active()) { p.revealed = true; hands.set(p.id, this.evalHand(p)); }
    let scoop = null;
    const { awards, potResults } = this.distributeParts((ids) => {
      const perRiver = [0, 1, 2].map((r) => {
        const best = Math.max(...ids.map((id) => hands.get(id).boards[r].score));
        return ids.filter((id) => hands.get(id).boards[r].score === best);
      });
      const sole = new Map();
      for (const w of perRiver) if (w.length === 1) sole.set(w[0], (sole.get(w[0]) || 0) + 1);
      const top = [...sole.entries()].find(([, n]) => n >= 2);
      if (top) { scoop = top[0]; return [{ weight: 1, ids: [top[0]] }]; }
      return perRiver.map((w) => ({ weight: 1, ids: w }));
    });
    const winners = [...awards.entries()].map(([id, amount]) => ({ id, amount, hand: hands.get(id).name }));
    const msg = winners.map((w) => `${this.player(w.id).name} ${w.id === scoop ? 'scoops' : 'wins'} ${w.amount}`).join(', ');
    this.note(msg);
    const shown = {};
    for (const [id, h] of hands) shown[id] = h.name;
    this.finish({ uncontested: false, winners, pots: potResults, hands: shown, message: msg });
  }

  showdownTpp() {
    this.clearTimer();
    this.toAct = -1;
    const hands = new Map();
    for (const p of this.active()) { p.revealed = true; hands.set(p.id, this.evalHand(p)); }
    let scoop = null;
    const { awards, potResults } = this.distributeParts((ids) => {
      const tpBest = Math.max(...ids.map((id) => hands.get(id).tp.score));
      const pkBest = Math.max(...ids.map((id) => hands.get(id).poker.score));
      const tpW = ids.filter((id) => hands.get(id).tp.score === tpBest);
      const pkW = ids.filter((id) => hands.get(id).poker.score === pkBest);
      if (tpW.length === 1 && pkW.length === 1 && tpW[0] === pkW[0]) { scoop = tpW[0]; return [{ weight: 1, ids: tpW }]; }
      return [{ weight: 1, ids: tpW }, { weight: 1, ids: pkW }];
    });
    const winners = [...awards.entries()].map(([id, amount]) => ({ id, amount, hand: hands.get(id).name }));
    const msg = winners.map((w) => `${this.player(w.id).name} ${w.id === scoop ? 'scoops' : 'wins'} ${w.amount}`).join(', ');
    this.note(msg);
    const shown = {};
    for (const [id, h] of hands) shown[id] = h.name;
    this.finish({ uncontested: false, winners, pots: potResults, hands: shown, message: msg });
  }

  showdown() {
    if (this.omaha3) return this.showdown3();
    if (this.tpp) return this.showdownTpp();
    this.clearTimer();
    this.toAct = -1;
    const hands = new Map();
    for (const p of this.active()) {
      const h = this.evalHand(p);
      p.revealed = true;
      hands.set(p.id, { power: h.score, name: h.name, best: h.cards });
    }
    const { awards, potResults } = this.distribute(hands);
    const winners = [...awards.entries()].map(([id, amount]) => ({ id, amount, hand: hands.get(id).name, best: hands.get(id).best }));
    const msg = winners.map((w) => `${this.player(w.id).name} wins ${w.amount} with ${w.hand}`).join(', ');
    this.note(msg);
    const shown = {};
    for (const [id, h] of hands) shown[id] = h.name;
    this.finish({ uncontested: false, winners, pots: potResults, hands: shown, message: msg });
  }

  view(viewerId) {
    const me = this.player(viewerId);
    const v = this.baseView(viewerId);
    v.kind = 'flop';
    v.street = this.street;
    v.board = this.board;
    v.rivers = this.rivers;
    v.joker = this.tpp ? (this.board[0] || null) : null;
    v.jokerRanks = this.jokerRanks ? [...this.jokerRanks] : null;
    v.sbSeat = this.sbSeat;
    v.bbSeat = this.bbSeat;
    v.pot = this.ps.reduce((s, p) => s + p.contrib - p.bet, 0);
    v.totalPot = this.totalPot();
    v.currentBet = this.currentBet;
    v.players = this.ps.map((p) => ({
      id: p.id, seat: p.seat, stack: p.stack, bet: p.bet, folded: p.folded, allIn: p.allIn,
      lastAction: p.lastAction,
      cards: (p.id === viewerId || p.revealed) ? p.cards : p.cards.map(() => null),
      revealed: p.revealed,
    }));
    if (me) {
      v.me = { cards: me.cards, folded: me.folded };
      if (!me.folded || this.ended) v.me.handName = this.evalHand(me).name;
      if (this.ended && this.result) {
        const w = this.result.winners.find((x) => x.id === me.id);
        if (w && w.best) v.me.best = w.best;
      }
      if (!this.ended && this.ps[this.toAct] === me) v.me.legal = this.legal(me);
      v.me.canShow = this.ended && !me.revealed;
    }
    return v;
  }
}

module.exports = { FlopHand };
