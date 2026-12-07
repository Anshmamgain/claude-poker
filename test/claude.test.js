'use strict';
// You against your own Claude, end to end on the in-memory Redis: the MCP handshake, Claude's seat,
// hidden cards both ways, Claude's moves through tools, waiting for its turn, and bad links.
process.env.CLAUDE_WAIT_MS = '1200';
const test = require('node:test');
const assert = require('node:assert');
const { handle } = require('../server/serverless');
const { handleMcp, TOOLS } = require('../server/claude');

const call = async (op, body) => (await handle(op, body)).json;
const who = (r) => ({ code: r.code, playerId: r.playerId, token: r.token, sid: r.sid });
let rid = 0;
const mcp = async (key, method, params, how = 'path') => (await handleMcp({
  method: 'POST',
  key: how === 'path' ? key : undefined,
  auth: how === 'bearer' ? `Bearer ${key}` : undefined,
  body: { jsonrpc: '2.0', id: ++rid, method, params },
})).json;
const tool = async (key, name, args = {}, how) => {
  const r = await mcp(key, 'tools/call', { name, arguments: args }, how);
  return { text: r.result.content.map((c) => c.text).join('\n'), isError: !!r.result.isError };
};
const cardText = (c) => `${{ T: '10' }[c[0]] || c[0]}${{ s: '♠', h: '♥', d: '♦', c: '♣' }[c[1]]}`;
const view = async (p) => (await call('poll', { ...who(p), v: null })).state;

// You sit down, seat your Claude, get its link, and start.
async function versusClaude(name = 'Asha') {
  const me = await call('create', { name, table: 'Me vs my Claude' });
  assert.ok((await call('act', { ...who(me), msg: { type: 'sit', seat: 0, amount: 1000 } })).ok);
  const added = await call('act', { ...who(me), msg: { type: 'add-claude' } });
  assert.ok(added.ok, added.error);
  const { key, seat } = await call('claude-key', who(me));
  assert.ok(key && seat);
  assert.ok((await call('act', { ...who(me), msg: { type: 'start' } })).ok);
  return { me, key, seat };
}

test('speaks MCP: initialize, tools, notifications, unknown methods', async () => {
  const init = await mcp('', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.strictEqual(init.result.protocolVersion, '2025-06-18');
  assert.strictEqual(init.result.serverInfo.name, 'claude-poker');
  assert.ok(/playing poker against the user/.test(init.result.instructions));
  const list = await mcp('', 'tools/list', {});
  assert.deepStrictEqual(list.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  assert.strictEqual((await handleMcp({ method: 'POST', body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202);
  assert.strictEqual((await mcp('', 'nope/nope', {})).error.code, -32601);
  assert.strictEqual((await handleMcp({ method: 'GET' })).status, 405);
});

test('your Claude gets its own seat, its own hidden cards, and never sees yours', async () => {
  const { me, key, seat } = await versusClaude();
  const mine = await view(me);
  const claudeSeat = mine.players.find((p) => p.id === seat);
  assert.ok(claudeSeat && claudeSeat.claudeSeat && claudeSeat.seat !== null && claudeSeat.stack >= 980, 'Claude sits with chips (less its blind)');
  assert.strictEqual(mine.settings.turnTime, 0, 'no move timer while a Claude plays');

  // your browser never receives Claude's cards
  const theirs = mine.hand.players.find((p) => p.id === seat);
  assert.ok(theirs.cards.every((c) => c === null), "the browser got Claude's cards");

  // Claude sees its own two cards and not yours
  const look = await tool(key, 'look_at_table');
  assert.ok(!look.isError, look.text);
  assert.ok(/YOU, Claude/.test(look.text));
  assert.ok(!mine.hand.me.cards.every((c) => look.text.includes(cardText(c))), "Claude's tools leaked your cards");
  const own = look.text.match(/Your cards: (\S+) (\S+)/);
  assert.ok(own, 'Claude is told its own cards');
  assert.ok(!mine.hand.me.cards.map(cardText).includes(own[1]) || !mine.hand.me.cards.map(cardText).includes(own[2]));
});

test('Claude plays through its tools, and waits for its turn', async () => {
  const { me, key, seat } = await versusClaude('Bilal');
  for (let i = 0; i < 40; i++) {
    const v = await view(me);
    if (!v.hand || v.hand.ended) break;
    if (v.hand.toActId === me.playerId) {
      // while it's your move, Claude cannot act and its wait returns without its turn
      const early = await tool(key, 'make_move', { action: 'call' });
      assert.ok(early.isError && /not your turn/.test(early.text), early.text);
      const waited = await tool(key, 'wait_for_my_turn');
      assert.ok(/Still (waiting on|not your turn)/.test(waited.text), waited.text);
      const L = v.hand.me.legal;
      assert.ok((await call('act', { ...who(me), msg: { type: L.canCheck ? 'check' : 'call' } })).ok);
    } else {
      assert.strictEqual(v.hand.toActId, seat);
      const ready = await tool(key, 'wait_for_my_turn');
      assert.ok(/IT IS YOUR TURN/.test(ready.text), ready.text);
      const canCheck = /Your options: check/.test(ready.text);
      const r = await tool(key, 'make_move', { action: canCheck ? 'check' : 'call' });
      assert.ok(!r.isError, r.text);
    }
  }
  const end = await view(me);
  assert.ok(end.hand.ended, 'the hand finished between you and your Claude');
  assert.strictEqual(end.players.reduce((n, p) => n + p.stack, 0), 2000, 'no chips lost');
  assert.strictEqual(end.players.find((p) => p.id === seat).claude, true, 'the seat shows Claude is connected');
  const talk = await tool(key, 'say_at_table', { text: 'nice hand, Bilal' });
  assert.ok(!talk.isError);
  const after = await view(me);
  assert.strictEqual(after.chat.at(-1).claude, true);
});

test('bad links explain themselves, and one link follows you to a new table', async () => {
  const bad = await tool('not-a-real-key-not-a-real-key', 'look_at_table');
  assert.ok(bad.isError && /not connected to a seat/.test(bad.text));
  assert.ok((await tool('', 'wait_for_my_turn')).isError);
  const first = await versusClaude('Chirag');
  const second = await call('create', { name: 'Chirag', table: 'Rematch' });
  await call('act', { ...who(second), msg: { type: 'sit', seat: 0, amount: 1000 } });
  assert.ok((await call('claude-key', { ...who(second), claudeKey: first.key })).error, 'no Claude seated there yet');
  await call('act', { ...who(second), msg: { type: 'add-claude' } });
  const again = await call('claude-key', { ...who(second), claudeKey: first.key });
  assert.strictEqual(again.key, first.key, 'same link, new table');
  assert.ok((await tool(first.key, 'look_at_table')).text.includes('Rematch'));
});
