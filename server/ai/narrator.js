'use strict';
// Turns a player's own view of the table into plain text an AI can read.
// It only ever sees what that player sees: their own cards, the board, and what others have shown.

const SUIT = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const SUIT_SYM = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK = { T: '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };
const card = (c) => (c ? `${RANK[c[0]] || c[0]}${SUIT_SYM[c[1]]}` : '??');
const cards = (list) => (list && list.length ? list.map(card).join(' ') : '-');
const spoken = (c) => `${{ T: 'ten', J: 'jack', Q: 'queen', K: 'king', A: 'ace' }[c[0]] || c[0]} of ${SUIT[c[1]]}`;
const nameOf = (s, id) => (s.players.find((p) => p.id === id) || {}).name || 'someone';

class Narrator {
  constructor() {
    this.hand = 0;
    this.history = [];
    this.seen = new Map(); // id -> { act, stack }
    this.board = 0;
    this.recapped = 0;
    this.lastRecap = null;
    this.recaps = []; // finished hands, newest last
  }

  // Feed every state update in; it keeps a running action log for the current hand.
  update(s) {
    const h = s.hand;
    if (!h) return;
    if (s.handNo !== this.hand) {
      this.hand = s.handNo;
      this.history = [`Hand ${s.handNo}: ${s.variants[h.variant]}, dealer ${nameOf(s, s.seats[h.dealerSeat])}`];
      this.seen = new Map();
      this.board = 0;
    }
    const boardMoved = h.kind === 'flop' && h.board.length !== this.board;
    for (const p of h.players) {
      const prev = this.seen.get(p.id);
      const drop = prev ? prev.stack - p.stack : 0;
      if (p.lastAction && (!prev || p.lastAction !== prev.act || drop > 0)) this.history.push(`${nameOf(s, p.id)}: ${p.lastAction}`);
      // The call that closes a street is wiped when the next card comes, so recover it from the stack.
      else if (boardMoved && drop > 0 && !p.lastAction) this.history.push(`${nameOf(s, p.id)}: Call ${drop}`);
      this.seen.set(p.id, { act: p.lastAction, stack: p.stack });
    }
    if (boardMoved) {
      this.history.push(`${{ 3: 'Flop', 4: 'Turn', 5: 'River' }[h.board.length] || 'Board'}: ${cards(h.board)}`);
      this.board = h.board.length;
    }
    if (h.ended && this.recapped !== s.handNo) {
      this.recapped = s.handNo;
      if (h.result && h.result.message) this.history.push(`Result: ${h.result.message}`);
      for (const p of h.players) {
        if (p.cards && p.cards[0] && p.id !== s.me) {
          const hn = h.result && h.result.hands && h.result.hands[p.id];
          this.history.push(`${nameOf(s, p.id)} showed ${cards(p.cards)}${hn ? ` (${hn})` : ''}`);
        }
      }
      const me = nameOf(s, s.me);
      if (h.me && h.me.cards) this.history.push(`${me} had ${cards(h.me.cards)}${h.me.handName ? ` (${h.me.handName})` : ''}`);
      this.lastRecap = this.history.slice();
      this.recaps.push(this.lastRecap.join('; '));
      if (this.recaps.length > 30) this.recaps.shift();
    }
  }

  // The whole table, from this player's seat.
  text(s, reason) {
    if (!s) return 'Not at the table yet.';
    const out = [];
    const st = s.settings;
    const game = s.variants[st.variant];
    const stakes = (st.variant === 'holdem' || st.variant === 'omaha') ? `blinds ${st.sb}/${st.bb}` : `boot ${st.boot}`;
    if (reason) out.push(`>>> ${reason} <<<`);
    out.push(`Table "${s.name}". Next game: ${game}, ${stakes}. Host: ${nameOf(s, s.hostId)}${s.paused ? '. Game is PAUSED' : ''}.`);
    const h = s.hand;
    const live = h && !h.ended;
    if (h) {
      out.push(`Hand ${s.handNo} (${s.variants[h.variant]})${h.ended ? ' is over' : ''}${h.kind === 'flop' ? `, street: ${h.street}` : `, current stake: ${h.stake}`}, pot: ${h.totalPot}`);
      if (h.kind === 'flop') out.push(`Board: ${cards(h.board)}`);
    } else {
      out.push('No hand running right now.');
    }
    out.push('Players:');
    for (const p of s.players) {
      if (p.seat === null) { out.push(`  ${p.name}: watching`); continue; }
      const hp = h && h.players.find((x) => x.id === p.id);
      const bits = [`  ${p.name}${p.id === s.me ? ' (YOU)' : ''}: stack ${p.stack}`];
      if (p.pendingChips) bits.push(`+${p.pendingChips} arriving after this hand`);
      if (hp) {
        if (h.dealerSeat === p.seat) bits.push('dealer');
        if (h.kind === 'flop' && hp.bet) bits.push(`has ${hp.bet} in front this street`);
        if (h.kind === 'teenpatti') bits.push(hp.seen ? 'playing seen' : 'playing blind', `put in ${hp.contrib} so far`);
        if (hp.lastAction) bits.push(`last action: ${hp.lastAction}`);
        if (hp.folded) bits.push('FOLDED');
        if (hp.allIn) bits.push('ALL-IN');
        if (p.id !== s.me && hp.cards && hp.cards[0]) bits.push(`shows ${cards(hp.cards)}`);
      } else if (live) bits.push('not in this hand');
      if (p.sitOut) bits.push('sitting out');
      out.push(bits.join(', '));
    }
    if (h && h.me) {
      if (h.kind === 'teenpatti' && !h.me.seen) out.push('Your cards: you have not looked yet (you are blind)');
      else if (h.me.cards) out.push(`Your cards: ${cards(h.me.cards)} (${h.me.cards.map(spoken).join(', ')})${h.me.handName ? `. You have: ${h.me.handName}` : ''}`);
    }
    if (live && h.me && h.me.legal) out.push(`Your options: ${this.options(s).join(' | ')}`);
    if (h && h.me && h.me.sideShowRequest) out.push(`${nameOf(s, h.me.sideShowRequest.fromId)} asks you for a side show. Answer with accept_sideshow or deny_sideshow.`);
    if (live && h.toActId && h.toActId !== s.me) out.push(`Waiting on ${nameOf(s, h.toActId)} to act.`);
    if (h && this.history.length) out.push('This hand so far:', ...this.history.map((l) => `  ${l}`));
    const led = s.ledger.rows.map((r) => `${r.name} ${r.net >= 0 ? '+' : ''}${r.net}`).join(', ');
    if (led) out.push(`Night so far (net chips): ${led}`);
    return out.join('\n');
  }

  options(s) {
    const h = s.hand;
    const L = h.me.legal;
    const opts = [];
    if (h.kind === 'flop') {
      opts.push(L.canCheck ? 'check' : `call ${L.toCall}`);
      if (L.canRaise) opts.push(`raise with amount between ${L.minRaiseTo} and ${L.maxRaiseTo} (amount is your TOTAL bet this street; you already have ${L.bet} in)`);
      opts.push(`allin (${L.stack + L.bet} total)`, 'fold');
    } else {
      if (!L.seen) opts.push('see (look at your cards; free now, but seen players pay double from then on)');
      if (L.canChaal) opts.push(`chaal ${L.chaal}`);
      if (L.canRaise) opts.push(`raise ${L.raise} (doubles the stake)`);
      if (L.allIn) opts.push(`allin ${L.allIn}`);
      if (L.canShow) opts.push(`show (costs ${L.showCost})`);
      if (L.canSideShow) opts.push(`sideshow with ${nameOf(s, L.sideShowTarget)}`);
      opts.push('pack');
    }
    return opts;
  }
}

module.exports = { Narrator, card, cards };
