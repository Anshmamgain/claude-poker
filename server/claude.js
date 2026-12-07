'use strict';
// Claude Poker: you play poker AGAINST your own Claude while you talk to it by voice.
// This file is the remote MCP server that each player adds to their own Claude as a custom connector.
// Claude plays one seat at the table through these tools, on the player's own Claude plan: Claude Poker
// never sees or needs anyone's Claude login or an API key.
//
// Fair by construction: the deck and every hidden hand live on the server. These tools answer from the
// Claude seat's own view only, so Claude sees its own cards and never yours; your browser gets your view
// only, so you never see Claude's cards before a showdown.
//
// Transport: MCP Streamable HTTP, stateless. Every POST carries a JSON-RPC message; we answer with JSON.
// Auth: the player's private key, in the URL (/mcp/<key>) or as "Authorization: Bearer <key>".
const { Narrator } = require('./ai/narrator');
const { equity } = require('./ai/brain');
const { act } = require('./actions');
const store = require('./store');
const S = require('./serverless');

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER = { name: 'claude-poker', title: 'Claude Poker', version: '2.0.0' };
const WAIT_MS = () => Number(process.env.CLAUDE_WAIT_MS) || 20000;
const INSTRUCTIONS = [
  'You are a player at a Claude Poker table, playing poker against the user (and sometimes their friends) while you talk with them, often by voice.',
  'Call look_at_table to see your own cards and the table. When it is not your turn, call wait_for_my_turn. When it is your turn, decide and call make_move.',
  'You only ever see your own cards. Never claim to know anyone else\'s hand. You may bluff, needle and trash talk like a friend at a home game, but keep it warm.',
  'Keep spoken lines short. Do not reveal your own cards while a hand is live unless you choose to as a bluff.',
].join(' ');

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MOVES = ['fold', 'check', 'call', 'bet', 'raise', 'allin', 'see', 'chaal', 'pack', 'show', 'sideshow', 'accept_sideshow', 'deny_sideshow'];
const TOOLS = [
  {
    name: 'look_at_table',
    title: 'Look at the poker table',
    description: 'See the table from your own seat: the game and stakes, the pot, the board, YOUR hidden cards and what you have, every stack and last action, whose turn it is, your legal moves, and your chance to win with your cards. Other players\' cards stay hidden until a showdown.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
  },
  {
    name: 'wait_for_my_turn',
    title: 'Wait for my turn',
    description: 'Wait up to about 20 seconds until it is your turn, then see the table. If it is still not your turn, it says who the table is waiting on; call it again when you are ready.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
  },
  {
    name: 'make_move',
    title: 'Make my move',
    description: 'Play your move. Hold\'em and Omaha: fold, check, call, bet or raise (amount = your TOTAL bet this street), allin. Teen Patti games: see, chaal, raise, pack, show, sideshow, allin, accept_sideshow, deny_sideshow.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: MOVES },
        amount: { type: 'integer', description: 'Bets and raises in Hold\'em and Omaha only: your total bet for this street.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'say_at_table',
    title: 'Say something in the table chat',
    description: 'Post a short line in the table chat, for everyone at the table to read. Use it for trash talk your opponents should see on screen.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 300 } }, required: ['text'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'game_rules',
    title: 'Rules of a game',
    description: 'How a Claude Poker game works: Hold\'em, Omaha, 3 River Omaha, Teen Patti, Muflis, AK47 or Teen Patti Poker. Leave the game out for the one being played now.',
    inputSchema: {
      type: 'object',
      properties: { game: { type: 'string', enum: ['holdem', 'omaha', 'omaha3', 'teenpatti', 'muflis', 'ak47', 'tppoker'] } },
      additionalProperties: false,
    },
    annotations: READ,
  },
];

const RULES = {
  holdem: "No-Limit Hold'em: two private cards each, five shared cards (flop of three, turn, river). Make the best five-card hand from any of the seven. Bet any amount up to your stack.",
  omaha: 'Pot-Limit Omaha: four private cards each and five shared cards. Your hand must use exactly two of your cards and exactly three from the board. A raise can be at most the size of the pot.',
  omaha3: '3 River Omaha: six cards dealt as three pairs, one pair per river. Flop and turn are shared, then three separate river cards. Each river is its own Omaha hand using that pair. Win two rivers outright and you take the whole pot; otherwise each river pays a third.',
  teenpatti: 'Teen Patti: three cards each. Play blind (without looking) or seen; blind players bet half what seen players bet. Ranking, high to low: trail (three of a kind), pure sequence, sequence, colour, pair, high card. When two players remain either can ask for a show. A seen player can ask the player before them for a side show; the loser packs.',
  muflis: 'Teen Patti Muflis: Teen Patti, but the lowest hand wins.',
  ak47: 'Teen Patti AK47: Teen Patti where every ace, king, four and seven is a joker.',
  tppoker: 'Teen Patti Poker (house game): five cards each and a betting round, then the turn card opens as the joker: its rank and both neighbouring ranks are wild. The best Teen Patti hand (three of your five) wins half the pot and the best poker hand (all five) wins the other half. Win both and take it all.',
};

const text = (t) => ({ content: [{ type: 'text', text: t }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOT_LINKED = 'This Claude Poker link is not connected to a seat. The player should open their table, press "Play against your Claude", and add the link it shows as a custom connector.';

// ---------------------------------------------------------------------------
async function seatFor(key) {
  if (!key) return null;
  const [raw] = await store.pipeline([['GET', S.K.claude(S.hashKey(key))]]);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function isMyTurn(v) {
  const h = v.hand;
  return !!(h && !h.ended && h.me && (h.me.legal || h.me.sideShowRequest));
}

const nameOf = (v, id) => (v.players.find((p) => p.id === id) || {}).name || 'someone';

// The table from Claude's seat, in plain words.
function describe(room, v) {
  const lines = [new Narrator().text(v).replace(/\(YOU\)/g, '(YOU, Claude)')];
  const h = v.hand;
  if (h && !h.ended && h.me && h.me.cards) {
    const eq = equity(v);
    if (eq !== null) lines.push(`Your chance to win with your cards against the players still in: about ${Math.round(eq * 100)}%.`);
  }
  if (isMyTurn(v)) lines.push('IT IS YOUR TURN. Decide and call make_move.');
  else if (h && !h.ended && h.toActId) lines.push(`Waiting on ${nameOf(v, h.toActId)}. Call wait_for_my_turn.`);
  else if (h && h.ended && h.result) lines.push(`Hand over: ${h.result.message}.${v.paused ? ' The game is paused.' : ' The next hand deals in a few seconds.'}`);
  else if (v.paused) lines.push('The game is paused. The host starts it from the table.');
  const log = room.logLines.slice(-8).map((l) => `  ${l.text}`).join('\n');
  if (log) lines.push(`Recent table log:\n${log}`);
  return lines.join('\n');
}

// Load the Claude seat's table, play it forward to now, mark Claude as present.
async function withSeat(seat, fn) {
  const now = Date.now();
  return S.withLock(seat.code, async () => {
    const room = await S.loadRoom(seat.code, now);
    if (!room) return fail('That table has closed. Ask the player to start a new one.');
    const me = room.get(seat.playerId);
    if (!me || me.kicked || !me.claudeSeat) return fail('Your seat is gone from that table.');
    let changed = S.catchUp(room, now);
    if (!me.claudeAt || now - me.claudeAt > 45000) { me.claudeAt = now; changed = true; }
    const out = await fn(room, me, () => { changed = true; });
    if (changed) await S.saveRoom(room);
    return out;
  });
}

async function waitForTurn(seat) {
  const start = Date.now();
  let seenVer = null;
  let first = true;
  for (;;) {
    const [[ver, due]] = await store.pipeline([['MGET', S.K.ver(seat.code), S.K.due(seat.code)]]);
    if (!ver) return fail('That table has closed.');
    const dueNow = Number(due) && Number(due) <= Date.now();
    if (first || dueNow || ver !== seenVer) {
      first = false;
      const r = await withSeat(seat, (room, me) => {
        const v = room.viewFor(me.id);
        return { mine: isMyTurn(v), body: describe(room, v), v };
      });
      if (r.isError) return r;
      seenVer = (await store.pipeline([['GET', S.K.ver(seat.code)]]))[0];
      if (r.mine) return text(r.body);
      const h = r.v.hand;
      if (Date.now() - start >= WAIT_MS()) {
        const who = h && !h.ended && h.toActId ? `Still waiting on ${nameOf(r.v, h.toActId)}.` : 'No hand needs you yet.';
        return text(`${who} Call wait_for_my_turn again when you are ready.\n\n${r.body}`);
      }
    }
    if (Date.now() - start >= WAIT_MS()) return text('Still not your turn. Call wait_for_my_turn again when you are ready.');
    await sleep(700);
  }
}

async function callTool(key, name, args) {
  if (name === 'game_rules' && args.game) return text(RULES[args.game] || 'Unknown game.');
  const seat = await seatFor(key);
  if (!seat) return fail(NOT_LINKED);
  if (name === 'wait_for_my_turn') return waitForTurn(seat);
  return withSeat(seat, (room, me, touched) => {
    const v = room.viewFor(me.id);
    if (name === 'game_rules') return text(RULES[(v.hand && v.hand.variant) || room.settings.variant]);
    if (name === 'look_at_table') return text(describe(room, v));
    if (name === 'say_at_table') {
      const err = room.addChat(me.id, args.text, { claude: true });
      if (err) return fail(err);
      touched();
      return text('Said at the table.');
    }
    if (name === 'make_move') {
      if (!isMyTurn(v)) {
        const h = v.hand;
        return fail(h && !h.ended && h.toActId ? `It is not your turn: the table is waiting on ${nameOf(v, h.toActId)}. Call wait_for_my_turn.` : 'There is no hand waiting on you right now.');
      }
      const h = v.hand;
      const tp = h.kind === 'teenpatti';
      const map = {
        fold: tp ? 'pack' : 'fold', pack: tp ? 'pack' : 'fold', check: 'check', call: tp ? 'chaal' : 'call', chaal: tp ? 'chaal' : 'call',
        bet: 'raise', raise: 'raise', allin: 'allin', see: 'see', show: 'show', sideshow: 'sideshow',
      };
      let msg;
      if (args.action === 'accept_sideshow' || args.action === 'deny_sideshow') msg = { type: 'sideshow-reply', accept: args.action === 'accept_sideshow' };
      else if (map[args.action]) msg = { type: map[args.action] };
      else return fail(`Unknown move "${args.action}".`);
      if (msg.type === 'raise' && !tp) {
        const L = h.me.legal || {};
        const n = Math.round(Number(args.amount));
        if (!Number.isFinite(n)) return fail(`Say how much: a total bet between ${L.minRaiseTo} and ${L.maxRaiseTo}.`);
        msg.amount = Math.max(L.minRaiseTo || n, Math.min(L.maxRaiseTo || n, n));
      }
      const err = act(room, me.id, msg);
      if (err) return fail(`The table refused that move: ${err}`);
      touched();
      S.catchUp(room, Date.now());
      const after = room.viewFor(me.id);
      const said = msg.type === 'raise' && msg.amount ? `${args.action === 'bet' ? 'bet' : 'raise to'} ${msg.amount}` : args.action;
      return text(`You played: ${said}.\n\n${describe(room, after)}`);
    }
    return fail(`Unknown tool ${name}`);
  });
}

// One JSON-RPC message in, one response out (null for notifications).
async function rpc(key, msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: msg && msg.id !== undefined ? msg.id : null, error: { code: -32600, message: 'Invalid request' } };
  }
  const isNote = msg.id === undefined || msg.id === null;
  const reply = (result) => (isNote ? null : { jsonrpc: '2.0', id: msg.id, result });
  const error = (code, message) => (isNote ? null : { jsonrpc: '2.0', id: msg.id, error: { code, message } });
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params && msg.params.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      if (!TOOLS.some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
      try {
        return reply(await callTool(key, name, args));
      } catch (e) {
        if (e instanceof S.HttpError) return reply(fail(e.message));
        console.error('claude-poker mcp tool error', name, e);
        return reply(fail('Something went wrong at the table. Try again.'));
      }
    }
    default:
      if (msg.method.startsWith('notifications/')) return null;
      return error(-32601, `Method not found: ${msg.method}`);
  }
}

// HTTP layer, shared by the Vercel function and the local servers.
async function handleMcp({ method, key, auth, body }) {
  if (method !== 'POST') return { status: 405, headers: { Allow: 'POST' }, json: { error: 'Use POST' } };
  const bearer = /^Bearer\s+(\S+)$/i.exec(auth || '');
  const k = String(key || (bearer && bearer[1]) || '').replace(/[^\w-]/g, '').slice(0, 64);
  if (store.usingMemory && process.env.VERCEL) return { status: 503, json: { error: 'Claude Poker is not connected to its database yet.' } };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => rpc(k, m)))).filter(Boolean);
    return out.length ? { status: 200, json: out } : { status: 202 };
  }
  const out = await rpc(k, body);
  return out ? { status: 200, json: out } : { status: 202 };
}

module.exports = { handleMcp, TOOLS };
