'use strict';
// The Claude connector (remote MCP) end to end on the in-memory Redis:
// protocol basics, a player's Claude sees only that player's cards, moves, chat, the host switch, bad links.
const test = require('node:test');
const assert = require('node:assert');
const { handle } = require('../server/serverless');
const { handleMcp, TOOLS } = require('../server/claude');

const call = async (op, body) => (await handle(op, body)).json;
const who = (r) => ({ code: r.code, playerId: r.playerId, token: r.token, sid: r.sid });
let rid = 0;
const mcp = async (key, method, params, how = 'path') => {
  const out = await handleMcp({
    method: 'POST',
    key: how === 'path' ? key : undefined,
    auth: how === 'bearer' ? `Bearer ${key}` : undefined,
    body: { jsonrpc: '2.0', id: ++rid, method, params },
  });
  return out.json;
};
const tool = async (key, name, args = {}, how) => {
  const r = await mcp(key, 'tools/call', { name, arguments: args }, how);
  return { text: r.result.content.map((c) => c.text).join('\n'), isError: !!r.result.isError };
};
const cardText = (c) => `${{ T: '10' }[c[0]] || c[0]}${{ s: '♠', h: '♥', d: '♦', c: '♣' }[c[1]]}`;

async function table() {
  const host = await call('create', { name: 'Asha', table: 'Claude night' });
  const guest = await call('join', { code: host.code, name: 'Bilal' });
  await call('act', { ...who(host), msg: { type: 'sit', seat: 0, amount: 1000 } });
  await call('act', { ...who(guest), msg: { type: 'sit', seat: 3, amount: 1000 } });
  const s = (await call('poll', { ...who(host), v: null })).state;
  const req = s.requests.find((r) => r.playerId === guest.playerId);
  if (req) await call('act', { ...who(host), msg: { type: 'approve', reqId: req.id } });
  await call('act', { ...who(host), msg: { type: 'start' } });
  return { host, guest };
}

test('speaks MCP: initialize, tools, notifications, unknown methods', async () => {
  const init = await mcp('', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.strictEqual(init.result.protocolVersion, '2025-06-18');
  assert.ok(init.result.capabilities.tools);
  assert.strictEqual(init.result.serverInfo.name, 'claude-poker');
  const list = await mcp('', 'tools/list', {});
  assert.deepStrictEqual(list.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  const note = await handleMcp({ method: 'POST', body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
  assert.strictEqual(note.status, 202);
  assert.strictEqual((await mcp('', 'nope/nope', {})).error.code, -32601);
  assert.strictEqual((await handleMcp({ method: 'GET' })).status, 405);
});

test("a player's Claude sees only that player's cards, suggests, moves and chats", async () => {
  const { host, guest } = await table();
  const { key } = await call('claude-key', { ...who(host) });
  assert.ok(key && key.length >= 24);
  const hv = (await call('poll', { ...who(host), v: null })).state;
  const gv = (await call('poll', { ...who(guest), v: null })).state;

  const look = await tool(key, 'look_at_table');
  assert.ok(!look.isError, look.text);
  for (const c of hv.hand.me.cards) assert.ok(look.text.includes(cardText(c)), `own card ${c} missing`);
  assert.ok(!gv.hand.me.cards.every((c) => look.text.includes(cardText(c))), "the guest's hand leaked into the host's Claude");

  const odds = await tool(key, 'my_odds', {}, 'bearer');
  assert.ok(/\d+%/.test(odds.text), odds.text);

  const mover = hv.hand.toActId === host.playerId;
  const sug = await tool(key, 'suggest_move');
  assert.ok(mover ? /^Suggestion:/.test(sug.text) : /not your turn/i.test(sug.text), sug.text);

  // play the move Claude was told to make, when it is the host's turn
  if (!mover) {
    const L = gv.hand.me.legal;
    await call('act', { ...who(guest), msg: { type: L.canCheck ? 'check' : 'call' } });
  }
  const before = (await call('poll', { ...who(host), v: null })).state;
  const L = before.hand.me.legal;
  const moved = await tool(key, 'make_move', { action: L.canCheck ? 'check' : 'call' });
  assert.ok(!moved.isError, moved.text);
  const after = (await call('poll', { ...who(host), v: null })).state;
  assert.notStrictEqual(after.hand.toActId, host.playerId, 'the move went through');

  const chat = await tool(key, 'send_chat', { text: 'nice hand' });
  assert.ok(!chat.isError);
  const gv2 = (await call('poll', { ...who(guest), v: null })).state;
  const line = gv2.chat[gv2.chat.length - 1];
  assert.strictEqual(line.text, 'nice hand');
  assert.strictEqual(line.claude, true);
  assert.strictEqual(gv2.players.find((p) => p.id === host.playerId).claude, true, 'the seat shows Claude is with them');

  const rules = await tool(key, 'game_rules', { game: 'tppoker' });
  assert.ok(/joker/.test(rules.text));
});

test('the host can switch Claude off, and a bad link explains itself', async () => {
  const { host, guest } = await table();
  const { key } = await call('claude-key', { ...who(guest) });
  assert.ok(!(await tool(key, 'look_at_table')).isError);
  await call('act', { ...who(host), msg: { type: 'settings', patch: { allowClaude: false } } });
  const off = await tool(key, 'look_at_table');
  assert.ok(off.isError && /host has turned Claude off/.test(off.text), off.text);
  const bad = await tool('not-a-real-key-not-a-real-key', 'look_at_table');
  assert.ok(bad.isError && /not connected to a seat/.test(bad.text));
  const none = await tool('', 'my_odds');
  assert.ok(none.isError);
});

test('one Claude link follows the player to a new table', async () => {
  const first = await table();
  const { key } = await call('claude-key', { ...who(first.host) });
  const second = await call('create', { name: 'Asha', table: 'Second table' });
  const again = await call('claude-key', { ...who(second), claudeKey: key });
  assert.strictEqual(again.key, key, 'same key is kept');
  const look = await tool(key, 'look_at_table');
  assert.ok(look.text.includes('Second table'), look.text.slice(0, 200));
});
