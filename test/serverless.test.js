'use strict';
// The serverless API end to end, on the in-memory Redis: tables, privacy, timers and AI turns.
const test = require('node:test');
const assert = require('node:assert');
const { Room } = require('../server/room');
const snap = require('../server/snapshot');
const { handle } = require('../server/serverless');

const call = async (op, body) => (await handle(op, body)).json;
const who = (r) => ({ code: r.code, playerId: r.playerId, token: r.token, sid: r.sid });

test('timers are saved as deadlines and fire on the next request', () => {
  let room = new Room({ code: 'LAZY1', name: 'Lazy' });
  room.lazy = true;
  room.settings.turnTime = 30;
  const a = room.addPlayer('Asha'); const b = room.addPlayer('Bilal'); const c = room.addPlayer('Chirag');
  for (const [i, p] of [a, b, c].entries()) {
    room.sit(p.id, i, 1000);
    const req = room.requests.find((r) => r.playerId === p.id);
    if (req) room.decideRequest(room.hostId, req.id, true);
  }
  room.setPaused(room.hostId, false);
  assert.ok(room.hand && !room.hand.ended, 'a hand should be running');
  assert.strictEqual(room.hand.timer, null, 'serverless mode must not start real timers');
  const first = room.hand.ps[room.hand.toAct].id;
  room = snap.load(snap.save(room));
  assert.strictEqual(room.advance(Date.now() + 1000), false, 'nothing is due yet');
  // jump the clock: pretend the 30 s turn clock already ran out
  room.hand.deadline = Date.now() - 1;
  assert.ok(room.advance(Date.now()), 'the turn clock is due');
  assert.ok(room.hand.timedOut.has(first), 'the slow player timed out');
  assert.ok(room.dueAt() > 0, 'the next deadline is known');
});

test('the API keeps each hand private and plays a full hand', async () => {
  const host = await call('create', { name: 'Asha', table: 'Diwali table' });
  assert.ok(host.ok && host.code && host.state);
  const guest = await call('join', { code: host.code, name: 'Bilal' });
  assert.ok(guest.ok);
  assert.strictEqual((await call('act', { ...who(host), msg: { type: 'sit', seat: 0, amount: 1000 } })).ok, true);
  assert.strictEqual((await call('act', { ...who(guest), msg: { type: 'sit', seat: 1, amount: 1000 } })).ok, true);
  let s = (await call('poll', { ...who(host), v: null })).state;
  const req = s.requests.find((r) => r.playerId === guest.playerId);
  if (req) assert.strictEqual((await call('act', { ...who(host), msg: { type: 'approve', reqId: req.id } })).ok, true);
  const started = await call('act', { ...who(host), msg: { type: 'start' } });
  assert.ok(started.ok, started.error);

  // nobody sees the other player's cards
  const hv = (await call('poll', { ...who(host), v: null })).state;
  const gv = (await call('poll', { ...who(guest), v: null })).state;
  assert.strictEqual(hv.hand.me.cards.length, 2);
  for (const p of gv.hand.players || []) if (p.id === host.playerId) assert.ok((p.cards || []).every((c) => c === null));
  assert.ok(!JSON.stringify(gv).includes(JSON.stringify(hv.hand.me.cards)), 'guest view leaks the host cards');

  // nothing changed: the cheap poll answers with no state
  const quiet = await call('poll', { ...who(host), v: (await call('poll', { ...who(host), v: null })).v });
  assert.strictEqual(quiet.state, undefined);

  // play the hand out: whoever has the turn checks or calls
  for (let i = 0; i < 20; i++) {
    const v = (await call('poll', { ...who(host), v: null })).state;
    if (!v.hand || v.hand.ended) break;
    const mover = v.hand.toActId === host.playerId ? host : guest;
    const mv = (await call('poll', { ...who(mover), v: null })).state;
    const L = mv.hand.me.legal;
    const r = await call('act', { ...who(mover), msg: { type: L.canCheck ? 'check' : 'call' } });
    assert.ok(r.ok, r.error);
  }
  const end = (await call('poll', { ...who(host), v: null })).state;
  assert.ok(end.hand && end.hand.ended, 'the hand finished');
  const total = end.players.reduce((n, p) => n + p.stack, 0);
  assert.strictEqual(total, 2000, 'no chips lost through the API');

  // a wrong token is refused
  const bad = await handle('act', { ...who(guest), token: 'nope', msg: { type: 'fold' } });
  assert.strictEqual(bad.status, 403);
});

test('an AI player takes its turn on a later request', async () => {
  const host = await call('create', { name: 'Asha', table: 'With Alfred' });
  await call('act', { ...who(host), msg: { type: 'sit', seat: 0, amount: 1000 } });
  const added = await call('act', { ...who(host), msg: { type: 'add-ai' } });
  assert.ok(added.ok, added.error);
  await call('act', { ...who(host), msg: { type: 'start' } });
  let v = (await call('poll', { ...who(host), v: null })).state;
  assert.ok(v.hand && !v.hand.ended);
  // make sure it is the AI's move, then wait past its thinking time
  if (v.hand.toActId === host.playerId) {
    const L = v.hand.me.legal;
    await call('act', { ...who(host), msg: { type: L.canCheck ? 'check' : 'call' } });
    v = (await call('poll', { ...who(host), v: null })).state;
  }
  if (!v.hand.ended && v.hand.toActId !== host.playerId) {
    const before = JSON.stringify(v.hand);
    await new Promise((r) => setTimeout(r, 2700));
    const after = (await call('poll', { ...who(host), v: null })).state;
    assert.notStrictEqual(JSON.stringify(after.hand), before, 'the AI player moved');
  }
});
