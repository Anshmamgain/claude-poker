'use strict';
// Teen Patti: Classic, Muflis (lowest hand wins) and AK47 (every A, K, 4, 7 is a joker).
const { BaseHand } = require('./base');
const { evaluate, bestTeenPatti, jokerRanks } = require('../eval-teenpatti');
const { eval5, nameOf: pokerName } = require('../eval-poker');

class TeenPattiHand extends BaseHand {
  constructor(room, opts) {
    super(room, opts);
    this.kind = 'teenpatti';
    this.boot = opts.boot;
    this.stake = opts.boot; // the blind stake; seen players bet double
    this.maxStake = opts.chaalLimit > 0 ? opts.boot * opts.chaalLimit : 0;
    this.potLimit = opts.potLimit > 0 ? opts.boot * opts.potLimit : 0;
    this.sideShow = null; // { fromId, toId }
    this.peeks = new Map(); // viewerId -> Set of player ids they have seen through a side show
    this.sideShowResult = null;
    this.tpp = opts.variant === 'tppoker'; // Teen Patti Poker: 5 cards, a Teen Patti hand and a poker hand
    this.joker = null;
    this.jokerRanks = null;
    for (const p of this.ps) p.seen = false;
  }

  evalHand(p) {
    if (!this.tpp) return evaluate(p.cards, this.variant);
    const tp = bestTeenPatti(p.cards, this.jokerRanks);
    const pk = eval5(p.cards);
    pk.name = pokerName(pk);
    return { power: tp.power, tp, poker: pk, name: `${tp.name} + ${pk.name}` };
  }

  // Teen Patti pots: blind players legitimately pay half, so anyone still betting can win the whole pot.
  // Only an all-in player is capped, at what they put in (matched from each other player).
  buildPots() {
    const live = this.active();
    const levels = [...new Set(live.filter((p) => p.allIn).map((p) => p.contrib))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const lvl of levels) {
      let amount = 0;
      for (const p of this.ps) amount += Math.max(0, Math.min(p.contrib, lvl) - prev);
      const eligible = live.filter((p) => !p.allIn || p.contrib >= lvl).map((p) => p.id);
      if (amount > 0) pots.push({ amount, eligible });
      prev = lvl;
    }
    let rest = 0;
    for (const p of this.ps) rest += Math.max(0, p.contrib - prev);
    if (rest > 0) {
      const eligible = live.filter((p) => !p.allIn).map((p) => p.id);
      if (eligible.length) pots.push({ amount: rest, eligible });
      else if (pots.length) pots[pots.length - 1].amount += rest;
      else pots.push({ amount: rest, eligible: live.map((p) => p.id) });
    }
    return pots;
  }

  start() {
    const n = this.ps.length;
    for (let c = 0; c < (this.tpp ? 5 : 3); c++) {
      for (let k = 1; k <= n; k++) this.ps[(this.dealerIdx + k) % n].cards.push(this.deal(1)[0]);
    }
    if (this.tpp) { this.joker = this.deal(1)[0]; this.jokerRanks = jokerRanks(this.joker); }
    for (const p of this.ps) {
      const amt = this.pay(p, this.boot);
      p.lastAction = `Boot ${amt}`;
    }
    this.toAct = this.findFrom(this.next(this.dealerIdx), (p) => !p.folded && !p.allIn);
    this.continueTurn(true);
  }

  chaalAmount(p) { return p.seen ? this.stake * 2 : this.stake; }
  raiseAmount(p) { return p.seen ? this.stake * 4 : this.stake * 2; }

  // The player who acted just before p (nearest live player counter-clockwise).
  previousPlayer(p) {
    const i = this.ps.indexOf(p);
    for (let k = 1; k < this.ps.length; k++) {
      const q = this.ps[(i - k + this.ps.length) % this.ps.length];
      if (!q.folded && !q.allIn) return q;
    }
    return null;
  }

  legal(p) {
    const chaal = this.chaalAmount(p);
    const raise = this.raiseAmount(p);
    const can = this.canAct();
    const prev = this.previousPlayer(p);
    const sideShowOk = !this.tpp && p.seen && this.active().length >= 3 && prev && prev !== p && prev.seen && p.stack >= chaal;
    return {
      seen: p.seen,
      stake: this.stake,
      chaal,
      canChaal: p.stack >= chaal,
      raise,
      canRaise: p.stack >= raise && (!this.maxStake || this.stake * 2 <= this.maxStake),
      allIn: p.stack < chaal ? p.stack : 0,
      canShow: can.length === 2,
      showCost: Math.min(chaal, p.stack),
      canSideShow: !!sideShowOk,
      sideShowTarget: sideShowOk ? prev.id : null,
      stack: p.stack,
    };
  }

  act(id, action) {
    if (this.ended) return 'Hand is over';
    const p = this.player(id);
    if (!p) return 'You are not in this hand';
    const type = action.type;

    if (type === 'see') {
      if (p.folded) return 'You have packed';
      if (!p.seen) { p.seen = true; p.lastAction = 'Seen'; this.note(`${p.name} looked at their cards`); }
      return null;
    }

    if (type === 'sideshow-reply') {
      if (!this.sideShow || this.sideShow.toId !== id) return 'No side show request for you';
      this.resolveSideShow(!!action.accept);
      return null;
    }

    if (this.sideShow) return 'Waiting for the side show answer';
    if (this.ps[this.toAct] !== p) return 'Not your turn';
    const L = this.legal(p);

    if (type === 'pack' || type === 'fold') {
      p.folded = true;
      p.lastAction = 'Packed';
    } else if (type === 'chaal' || type === 'call') {
      if (!L.canChaal) return 'Not enough chips, go all-in or pack';
      this.pay(p, L.chaal);
      p.lastAction = `${p.seen ? 'Chaal' : 'Blind'} ${L.chaal}`;
    } else if (type === 'raise') {
      if (!L.canRaise) return this.maxStake && this.stake * 2 > this.maxStake ? 'Chaal limit reached' : 'Not enough chips to raise';
      this.pay(p, L.raise);
      this.stake *= 2;
      p.lastAction = `Raise ${L.raise}`;
    } else if (type === 'allin') {
      if (!L.allIn) return 'All-in is only for when you cannot cover the chaal';
      this.pay(p, p.stack);
      p.lastAction = `All-in ${L.allIn}`;
    } else if (type === 'show') {
      if (!L.canShow) return 'Show is only possible when two players are left';
      this.pay(p, L.showCost);
      p.lastAction = 'Show';
      this.clearTimer();
      this.doShow(p);
      return null;
    } else if (type === 'sideshow') {
      if (!L.canSideShow) return 'Side show is not available';
      this.pay(p, L.chaal);
      p.lastAction = `Side show ${L.chaal}`;
      const target = this.player(L.sideShowTarget);
      this.sideShow = { fromId: p.id, toId: target.id };
      this.note(`${p.name} asks ${target.name} for a side show`);
      this.startTimer(Math.min(this.turnTime || 20, 20), 'sideshow');
      return null;
    } else {
      return 'Unknown action';
    }
    this.clearTimer();
    this.continueTurn(false);
    return null;
  }

  resolveSideShow(accept) {
    const ss = this.sideShow;
    if (!ss) return;
    this.sideShow = null;
    this.clearTimer();
    const from = this.player(ss.fromId);
    const to = this.player(ss.toId);
    if (accept) {
      const hf = this.evalHand(from).power;
      const ht = this.evalHand(to).power;
      const loser = ht >= hf ? from : to; // tie goes against the one who asked
      loser.folded = true;
      loser.lastAction = 'Lost side show';
      if (!this.peeks.has(from.id)) this.peeks.set(from.id, new Set());
      if (!this.peeks.has(to.id)) this.peeks.set(to.id, new Set());
      this.peeks.get(from.id).add(to.id);
      this.peeks.get(to.id).add(from.id);
      this.sideShowResult = { fromId: from.id, toId: to.id, loserId: loser.id };
      this.note(`Side show: ${loser.name} packs`);
    } else {
      to.lastAction = 'Denied side show';
      this.note(`${to.name} denied the side show`);
    }
    this.toAct = this.ps.indexOf(from);
    this.continueTurn(false);
  }

  doShow(requester) {
    const live = this.active();
    if (live.length === 2 && !this.tpp) {
      const other = live.find((q) => q !== requester);
      const hr = this.evalHand(requester);
      const ho = this.evalHand(other);
      const winner = hr.power > ho.power ? requester : other; // tie: the one who asked for the show loses
      requester.revealed = true; other.revealed = true;
      const amount = this.totalPot();
      winner.stack += amount;
      const wh = winner === requester ? hr : ho;
      const msg = `${winner.name} wins ${amount} with ${wh.name}`;
      this.note(msg);
      return this.finish({
        uncontested: false,
        winners: [{ id: winner.id, amount, hand: wh.name }],
        hands: { [requester.id]: hr.name, [other.id]: ho.name },
        message: msg,
      });
    }
    return this.showdown();
  }

  continueTurn(isStart) {
    const live = this.active();
    if (live.length === 1) return this.winUncontested();
    if (this.potLimit && this.totalPot() >= this.potLimit) {
      this.note('Pot limit reached, cards are shown');
      return this.showdown();
    }
    if (this.canAct().length <= 1) return this.showdown();
    const from = isStart ? this.toAct : this.next(this.toAct);
    this.toAct = this.findFrom(from, (q) => !q.folded && !q.allIn);
    const cur = this.ps[this.toAct];
    this.startTimer(this.turnTime, 'turn', cur.id);
    return null;
  }

  onTimeout(id) {
    const p = this.player(id);
    if (!p || this.ps[this.toAct] !== p) return;
    this.timedOut.add(id);
    this.note(`${p.name} ran out of time`);
    this.act(id, { type: 'pack' });
  }

  winUncontested() {
    this.clearTimer();
    const w = this.active()[0];
    const amount = this.totalPot();
    w.stack += amount;
    this.note(`${w.name} wins ${amount}`);
    this.finish({ uncontested: true, winners: [{ id: w.id, amount }], message: `${w.name} wins ${amount}` });
  }

  // Teen Patti Poker: half the pot to the best Teen Patti hand, half to the best poker hand; one player winning both takes it all.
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
    if (this.tpp) return this.showdownTpp();
    this.clearTimer();
    this.toAct = -1;
    const hands = new Map();
    for (const p of this.active()) {
      const h = this.evalHand(p);
      p.revealed = true;
      hands.set(p.id, { power: h.power, name: h.name });
    }
    const { awards, potResults } = this.distribute(hands);
    const winners = [...awards.entries()].map(([id, amount]) => ({ id, amount, hand: hands.get(id).name }));
    const msg = winners.map((w) => `${this.player(w.id).name} wins ${w.amount} with ${w.hand}`).join(', ');
    this.note(msg);
    const shown = {};
    for (const [id, h] of hands) shown[id] = h.name;
    this.finish({ uncontested: false, winners, pots: potResults, hands: shown, message: msg });
  }

  view(viewerId) {
    const me = this.player(viewerId);
    const v = this.baseView(viewerId);
    v.kind = 'teenpatti';
    v.boot = this.boot;
    v.stake = this.stake;
    v.pot = this.totalPot();
    v.totalPot = v.pot;
    v.potLimit = this.potLimit;
    v.maxStake = this.maxStake;
    v.board = [];
    v.joker = this.joker;
    v.jokerRanks = this.jokerRanks ? [...this.jokerRanks] : null;
    const peeks = this.peeks.get(viewerId) || new Set();
    v.players = this.ps.map((p) => {
      const visible = (p.id === viewerId && p.seen) || p.revealed || peeks.has(p.id);
      return {
        id: p.id, seat: p.seat, stack: p.stack, bet: 0, contrib: p.contrib, folded: p.folded, allIn: p.allIn,
        seen: p.seen, lastAction: p.lastAction, revealed: p.revealed,
        cards: visible ? p.cards : p.cards.map(() => null),
        handName: (p.revealed || peeks.has(p.id)) ? this.evalHand(p).name : null,
      };
    });
    v.sideShow = this.sideShow;
    if (me) {
      const open = me.seen || me.revealed;
      v.me = { seen: open, folded: me.folded, cards: open ? me.cards : null };
      if (open) v.me.handName = this.evalHand(me).name;
      if (!this.ended && !this.sideShow && this.ps[this.toAct] === me) v.me.legal = this.legal(me);
      if (this.sideShow && this.sideShow.toId === me.id) v.me.sideShowRequest = { fromId: this.sideShow.fromId };
      v.me.canShow = this.ended && !me.revealed && me.seen;
    }
    return v;
  }
}

module.exports = { TeenPattiHand };
