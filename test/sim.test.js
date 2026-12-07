'use strict';
// Bots play thousands of hands of every game through the real Room API.
// Checks: no crashes, no stuck hands, chips are never created or destroyed, buy-ins wait for hand end.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { Room } = require('../server/room');
const snap = require('../server/snapshot');

const rnd = (n) => crypto.randomInt(n);

function makeTable(variant, nPlayers, extra = {}) {
  const room = new Room({ code: 'TEST', name: 'Sim', timing: { nextHand: 0, runout: 0 } });
  room.settings.turnTime = 0;
  room.settings.minBuyIn = 1;
  Object.assign(room.settings, { variant, ...extra });
  const ids = [];
  for (let i = 0; i < nPlayers; i++) {
    const p = room.addPlayer(`Bot${i}`);
    ids.push(p.id);
  }
  const stacks = [1000, 500, 40, 2000, 150, 1000, 75, 3000];
  ids.forEach((pid, i) => {
    assert.strictEqual(room.sit(pid, i, stacks[i % stacks.length]), null);
    // host auto-approves only itself; approve the rest
    const req = room.requests.find((r) => r.playerId === pid);
    if (req) assert.strictEqual(room.decideRequest(room.hostId, req.id, true), null);
  });
  return { room, ids };
}

function chipsInPlay(room) {
  let total = 0;
  for (const p of room.players.values()) total += p.stack + p.pendingChips + p.cashOut;
  return total;
}
function bought(room) {
  let t = 0;
  for (const p of room.players.values()) t += p.totalBuyIn;
  return t;
}

function botMove(room) {
  const h = room.hand;
  if (!h || h.ended) return false;
  if (h.kind === 'teenpatti' && h.sideShow) {
    assert.strictEqual(h.act(h.sideShow.toId, { type: 'sideshow-reply', accept: rnd(2) === 0 }), null);
    return true;
  }
  if (h.toAct < 0) return false;
  const p = h.ps[h.toAct];
  const L = h.legal(p);
  let move;
  if (h.kind === 'flop') {
    const r = rnd(100);
    if (r < 12) move = { type: 'fold' };
    else if (r < 20 && L.canRaise) move = { type: 'allin' };
    else if (r < 45 && L.canRaise) move = { type: 'raise', amount: L.minRaiseTo + rnd(Math.max(1, L.maxRaiseTo - L.minRaiseTo + 1)) };
    else move = { type: L.canCheck ? 'check' : 'call' };
  } else {
    if (!p.seen && rnd(3) === 0) assert.strictEqual(h.act(p.id, { type: 'see' }), null);
    const L2 = h.legal(p);
    const r = rnd(100);
    if (L2.allIn) move = r < 50 ? { type: 'allin' } : (L2.canShow ? { type: 'show' } : { type: 'pack' });
    else if (r < 12) move = { type: 'pack' };
    else if (r < 20 && L2.canShow) move = { type: 'show' };
    else if (r < 30 && L2.canSideShow) move = { type: 'sideshow' };
    else if (r < 50 && L2.canRaise) move = { type: 'raise' };
    else move = { type: 'chaal' };
  }
  const err = h.act(p.id, move);
  assert.strictEqual(err, null, `${h.variant} ${JSON.stringify(move)} rejected: ${err} legal=${JSON.stringify(L)}`);
  return true;
}

for (const variant of ['holdem', 'omaha', 'teenpatti', 'muflis', 'ak47', 'omaha3', 'tppoker']) {
  test(`${variant}: 1500 bot hands keep every chip accounted for`, () => {
    for (const n of (variant === 'omaha3' ? [2, 3, 6, 7] : [2, 3, 6, 8])) {
      const { room, ids } = makeTable(variant, n, { potLimit: variant === 'teenpatti' ? 200 : 0 });
      const total = bought(room);
      room.setPaused(room.hostId, false);
      let hands = 0; let guard = 0;
      while (hands < 1500 / 4 && guard < 200000) {
        guard++;
        const before = room.handNo;
        if (!botMove(room)) {
          // table broke: everyone left with chips is alone. Rebuy busted bots between hands.
          for (const pid of ids) {
            const p = room.get(pid);
            if (p.seat !== null && p.stack === 0 && !room.inLiveHand(pid)) {
              room.requestBuyIn(pid, 300);
              const req = room.requests.find((r) => r.playerId === pid);
              if (req) room.decideRequest(room.hostId, req.id, true);
            }
          }
          if (!room.hand || room.hand.ended) room.maybeStartHand();
          if (!room.hand || room.hand.ended) break;
        }
        if (room.handNo !== before) {
          hands++;
          // invariant: chips on the table + in the live pot + cashed out == everything bought in
          let live = 0;
          if (room.hand && !room.hand.ended) for (const hp of room.hand.ps) live += hp.stack + hp.contrib - room.get(hp.id).stack;
          assert.strictEqual(chipsInPlay(room) + live, bought(room), `${variant} n=${n} hand ${room.handNo}: chip leak`);
        }
        // mid-hand buy-in from a seated player must not touch their live stack
        if (guard % 97 === 0 && room.hand && !room.hand.ended) {
          const hp = room.hand.ps[0];
          const stackBefore = hp.stack;
          room.requestBuyIn(hp.id, 100);
          const req = room.requests.find((r) => r.playerId === hp.id);
          if (req) room.decideRequest(room.hostId, req.id, true);
          assert.strictEqual(room.hand.player(hp.id).stack, stackBefore, 'mid-hand buy-in changed a live stack');
          assert.ok(room.get(hp.id).pendingChips >= 100);
        }
      }
      assert.ok(hands > 50, `${variant} with ${n} players only played ${hands} hands`);
      // Finish any running hand, then compare totals.
      room.setPaused(room.hostId, true);
      let g = 0;
      while (room.hand && !room.hand.ended && g++ < 10000) botMove(room);
      const finalTotal = chipsInPlay(room);
      assert.strictEqual(finalTotal, bought(room), `${variant} n=${n}: chips ${finalTotal} != bought ${bought(room)} (started ${total})`);
      for (const p of room.players.values()) assert.ok(p.stack >= 0 && Number.isInteger(p.stack));
    }
  });
}

// Serverless mode saves the whole table after every request. Play every game with a save and reload
// after every single move, and check that no chip is created or lost on the way.
for (const variant of ['holdem', 'omaha', 'teenpatti', 'muflis', 'ak47', 'omaha3', 'tppoker']) {
  test(`${variant}: 300 hands with the table saved and reloaded after every move`, () => {
    let { room, ids } = makeTable(variant, 5, { potLimit: variant === 'teenpatti' ? 200 : 0 });
    room = snap.load(snap.save(room));
    room.setPaused(room.hostId, false);
    let guard = 0;
    while (room.handNo < 300 && guard++ < 200000) {
      if (!botMove(room)) {
        for (const pid of ids) {
          const p = room.get(pid);
          if (p.seat !== null && p.stack === 0 && !room.inLiveHand(pid)) {
            room.requestBuyIn(pid, 300);
            const req = room.requests.find((r) => r.playerId === pid);
            if (req) room.decideRequest(room.hostId, req.id, true);
          }
        }
        if (!room.hand || room.hand.ended) room.maybeStartHand();
        if (!room.hand || room.hand.ended) break;
      }
      room = snap.load(snap.save(room));
      if (!room.hand || room.hand.ended) assert.strictEqual(chipsInPlay(room), bought(room), `${variant} hand ${room.handNo}: chip leak after reload`);
    }
    assert.ok(room.handNo >= 300, `${variant} stopped at hand ${room.handNo}`);
    room.setPaused(room.hostId, true);
    let g = 0;
    while (room.hand && !room.hand.ended && g++ < 10000) { botMove(room); room = snap.load(snap.save(room)); }
    assert.strictEqual(chipsInPlay(room), bought(room), `${variant}: chips leaked across reloads`);
  });
}

test('standing up mid-hand folds and cashes out after the hand', () => {
  const { room, ids } = makeTable('holdem', 3);
  room.setPaused(room.hostId, false);
  const h = room.hand;
  const quitter = ids.find((pid) => h.ps[h.toAct].id !== pid);
  room.standUp(quitter);
  assert.ok(room.hand.player(quitter)?.folded || room.hand !== h);
  let g = 0;
  while (room.hand === h && !h.ended && g++ < 1000) botMove(room);
  const p = room.get(quitter);
  assert.strictEqual(p.seat, null);
  assert.ok(p.cashOut > 0);
});

test('settle-up transfers balance out', () => {
  const { settle } = require('../server/room');
  const rows = [{ id: 'a', name: 'A', net: 700 }, { id: 'b', name: 'B', net: -500 }, { id: 'c', name: 'C', net: -300 }, { id: 'd', name: 'D', net: 100 }];
  const t = settle(rows);
  const bal = { A: 700, B: -500, C: -300, D: 100 };
  for (const x of t) { bal[x.from] += x.amount; bal[x.to] -= x.amount; }
  assert.deepStrictEqual(Object.values(bal), [0, 0, 0, 0]);
});

test('omaha pot limit caps raises', () => {
  const { room } = makeTable('omaha', 3, { sb: 1, bb: 2 });
  room.settings.sb = 1; room.settings.bb = 2;
  room.setPaused(room.hostId, false);
  const h = room.hand;
  const L = h.legal(h.ps[h.toAct]);
  assert.strictEqual(L.maxRaiseTo, Math.min(7, h.ps[h.toAct].stack));
});

test('a restart mid-hand refunds the hand and keeps the ledger', () => {
  const { room } = makeTable('holdem', 4);
  room.setPaused(room.hostId, false);
  // play a few actions into a hand
  for (let i = 0; i < 3; i++) botMove(room);
  const saved = JSON.parse(JSON.stringify(room.toJSON()));
  const restored = Room.fromJSON(saved, { timing: { nextHand: 0, runout: 0 } });
  let chips = 0; let bought = 0;
  for (const p of restored.players.values()) { chips += p.stack + p.pendingChips + p.cashOut; bought += p.totalBuyIn; }
  assert.strictEqual(chips, bought);
  assert.strictEqual(restored.paused, true);
  assert.strictEqual(restored.hand, null);
});

test('teen patti: a blind player who wins takes the whole pot, even against a seen player who paid double', () => {
  const { room, ids } = makeTable('teenpatti', 3);
  room.setPaused(room.hostId, false);
  const h = room.hand;
  const [a, b, c] = h.ps;
  a.cards = ['Ah', 'Ad', 'As']; b.cards = ['2c', '7d', '9h']; c.cards = ['3c', '8d', 'Th'];
  a.contrib = 100; b.contrib = 200; c.contrib = 200; a.seen = false; b.seen = true; c.seen = true;
  a.stack = 500; b.stack = 500; c.stack = 500;
  c.folded = true;
  h.showdown();
  assert.strictEqual(room.get(a.id).stack, 500 + 500, 'blind winner should take all 500');
  void ids;
});

test('teen patti: an all-in player only wins what they matched', () => {
  const { room } = makeTable('teenpatti', 3);
  room.setPaused(room.hostId, false);
  const h = room.hand;
  const [a, b, c] = h.ps;
  a.cards = ['Ah', 'Ad', 'As']; b.cards = ['Kc', 'Kd', '9h']; c.cards = ['3c', '8d', 'Th'];
  a.contrib = 50; a.allIn = true; a.stack = 0;
  b.contrib = 300; c.contrib = 300; b.stack = 100; c.stack = 100;
  h.showdown();
  assert.strictEqual(room.get(a.id).stack, 150, 'all-in winner gets 50 from each');
  assert.strictEqual(room.get(b.id).stack, 100 + 500, 'best of the rest takes the side pot');
});

test('3 River Omaha: each river uses its own pair; two rivers outright scoop, otherwise thirds', () => {
  const { FlopHand } = require('../server/games/flop');
  const fake = { settings: { turnTime: 0 }, timing: { nextHand: 0, runout: 0 }, addLog() {}, onHandEnd() {}, broadcast() {} };
  const mk = () => new FlopHand(fake, { players: [{ id: 'a', name: 'A', seat: 0, stack: 0 }, { id: 'b', name: 'B', seat: 1, stack: 0 }, { id: 'c', name: 'C', seat: 2, stack: 0 }], dealerSeat: 0, variant: 'omaha3', sb: 5, bb: 10 });
  let h = mk();
  h.board = ['2c', '7d', '9h', 'Js']; h.rivers = ['3s', '4h', '5d'];
  // A's pair for river 1 is aces; the aces only count on river 1
  h.ps[0].cards = ['Ac', 'Ad', '8c', '6d', 'Kc', 'Qd'];
  const e = h.evalHand(h.ps[0]);
  assert.match(e.boards[0].name, /Aces/);
  assert.doesNotMatch(e.boards[2].name, /Aces/);
  // scoring with fixed scores: A wins rivers 1 and 2 outright -> whole pot
  const run = (scores) => {
    const x = mk();
    x.rivers = ['3s', '4h', '5d'];
    x.evalHand = (p) => ({ name: p.id, boards: scores[p.id].map((s) => ({ score: s })) });
    for (const p of x.ps) p.contrib = 100;
    x.showdown();
    return x.ps.map((p) => p.stack);
  };
  assert.deepStrictEqual(run({ a: [9, 9, 1], b: [1, 1, 9], c: [2, 2, 2] }), [300, 0, 0]);
  assert.deepStrictEqual(run({ a: [9, 1, 1], b: [1, 9, 1], c: [1, 1, 9] }), [100, 100, 100]);
  // a tied river is split; no outright double winner -> thirds
  assert.deepStrictEqual(run({ a: [9, 5, 1], b: [1, 5, 1], c: [1, 1, 9] }), [150, 50, 100]);
});

test('Teen Patti Poker: turn card and neighbours are jokers; Teen Patti half and poker half', () => {
  const { jokerRanks } = require('../server/eval-teenpatti');
  assert.deepStrictEqual([...jokerRanks('Th')].sort((a, b) => a - b), [9, 10, 11]);
  assert.deepStrictEqual([...jokerRanks('Ac')].sort((a, b) => a - b), [2, 13, 14]);
  assert.deepStrictEqual([...jokerRanks('2c')].sort((a, b) => a - b), [2, 3, 14]);
  const { FlopHand } = require('../server/games/flop');
  const fake = { settings: { turnTime: 0 }, timing: { nextHand: 0, runout: 0 }, addLog() {}, onHandEnd() {}, broadcast() {} };
  const mk = (a, b, turn) => {
    const h = new FlopHand(fake, { players: [{ id: 'a', name: 'A', seat: 0, stack: 0 }, { id: 'b', name: 'B', seat: 1, stack: 0 }], dealerSeat: 0, variant: 'tppoker', sb: 5, bb: 10 });
    h.board = [turn]; h.jokerRanks = jokerRanks(turn);
    h.ps[0].cards = a; h.ps[1].cards = b;
    for (const p of h.ps) p.contrib = 100;
    h.showdown();
    return h.ps.map((p) => p.stack);
  };
  // B: full house and a trail of 8s -> scoops
  assert.deepStrictEqual(mk(['Ac', '5d', '9h', 'Ks', '7c'], ['8c', '8d', '8h', '6s', '6c'], '2h'), [0, 200]);
  // A: two jokers (9, 10) make a trail; B: a flush wins poker -> split
  assert.deepStrictEqual(mk(['9c', 'Td', 'Ah', '4s', '2c'], ['2h', '5h', '7h', 'Jh', 'Kh'], 'Ts'), [100, 100]);
  // before the turn opens there are no jokers
  const h = new FlopHand(fake, { players: [{ id: 'a', name: 'A', seat: 0, stack: 0 }, { id: 'b', name: 'B', seat: 1, stack: 0 }], dealerSeat: 0, variant: 'tppoker', sb: 5, bb: 10 });
  h.ps[0].cards = ['9c', 'Td', 'Ah', '4s', '2c'];
  assert.doesNotMatch(h.evalHand(h.ps[0]).name, /jokers/);
});
