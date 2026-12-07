'use strict';
// Claude Poker for Claude: a remote MCP server that each player adds to their OWN Claude as a custom connector.
// Claude then talks poker with them, in voice mode too, on their own Claude plan. Claude Poker never sees or
// needs anyone's Claude login or an API key: Claude calls these tools, and the tools answer for one seat.
//
// Transport: MCP Streamable HTTP, stateless. Every POST carries a JSON-RPC message; we answer with JSON.
// Auth: the player's Claude Poker key, in the URL (/mcp/<key>) or as "Authorization: Bearer <key>".
const { Narrator } = require('./ai/narrator');
const { equity, hint, decide } = require('./ai/brain');
const { act } = require('./actions');
const store = require('./store');
const S = require('./serverless');

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER = { name: 'claude-poker', title: 'Claude Poker', version: '1.1.0' };
const INSTRUCTIONS = [
  'You are sitting beside the user at their Claude Poker poker table, talking it through with them, often by voice.',
  'Call look_at_table first and again whenever the hand may have moved on. You only ever see the user\'s own cards; never claim to know anyone else\'s.',
  'Keep spoken replies short and natural, like a friend at the table. Give odds in plain words.',
  'Only call make_move when the user clearly tells you which move to make. Never play on your own.',
].join(' ');

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const TOOLS = [
  {
    name: 'look_at_table',
    title: 'Look at my poker table',
    description: 'See the Claude Poker table from my seat: the game and stakes, the pot, the board, my cards and what I have, every player\'s stack and last action, whose turn it is, my options, and the recent table log.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
  },
  {
    name: 'my_odds',
    title: 'My hand and my odds',
    description: 'My cards, what I have, my chance to win against the players still in the hand, and what calling costs compared with the pot.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
  },
  {
    name: 'suggest_move',
    title: 'Suggest my move',
    description: 'A plain, numbers-based suggestion for my move right now, with the reason. One opinion to weigh, not an order.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
  },
  {
    name: 'make_move',
    title: 'Make my move',
    description: 'Play a move at the table for me. Use it only when I clearly say which move. Poker: fold, check, call, raise (amount = my TOTAL bet this street), allin. Teen Patti: see, chaal, raise, pack, show, sideshow, allin, accept_sideshow, deny_sideshow.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['fold', 'check', 'call', 'raise', 'allin', 'see', 'chaal', 'pack', 'show', 'sideshow', 'accept_sideshow', 'deny_sideshow'] },
        amount: { type: 'integer', description: 'Poker raises only: my total bet for this street.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'send_chat',
    title: 'Say something in the table chat',
    description: 'Post a short message in the table chat as me. Everyone sees it, marked as sent through Claude.',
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
const NOT_LINKED = 'This Claude Poker link is not connected to a seat. Open your Claude Poker table, press "Bring your Claude", and add the link it shows as a custom connector in Claude.';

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

function recentLog(room) {
  return room.logLines.slice(-12).map((l) => `  ${l.text}`).join('\n');
}

async function callTool(key, name, args) {
  if (name === 'game_rules' && args.game) return text(RULES[args.game] || 'Unknown game.');
  const seat = await seatFor(key);
  if (!seat) return fail(NOT_LINKED);
  const now = Date.now();
  return S.withLock(seat.code, async () => {
    const room = await S.loadRoom(seat.code, now);
    if (!room) return fail('That table has closed. Start or join a table and press "Bring your Claude" again.');
    const p = room.get(seat.playerId);
    if (!p || p.kicked) return fail('You are no longer at that table.');
    let changed = S.catchUp(room, now);
    const v0 = room.viewFor(p.id);
    if (name === 'game_rules') return text(RULES[(v0.hand && v0.hand.variant) || room.settings.variant]);
    if (!room.settings.allowClaude) return fail('The host has turned Claude off at this table, so I cannot look at it right now.');

    const stamp = () => { if (!p.claudeAt || now - p.claudeAt > 60000) { p.claudeAt = now; changed = true; } };
    const finish = async (result, force) => { stamp(); if (changed || force) await S.saveRoom(room); return result; };

    if (name === 'look_at_table') {
      const body = new Narrator().text(v0);
      const turn = isMyTurn(v0) ? '\nIT IS YOUR TURN.' : '';
      return finish(text(`${body}${turn}\nRecent table log:\n${recentLog(room)}`));
    }
    if (name === 'my_odds') {
      const h = v0.hand;
      if (!h || !h.me) return finish(text('You are not in a hand right now.'));
      const eq = equity(v0);
      const mine = new Narrator().text(v0).split('\n').filter((l) => l.startsWith('Your cards')).join(' ');
      const odds = hint(v0, eq) || (eq === null ? 'Your strength is unknown until you look at your cards.' : `Chance to win against the players still in: about ${Math.round(eq * 100)}%.`);
      return finish(text(`${mine}\n${odds}`.trim()));
    }
    if (name === 'suggest_move') {
      if (!isMyTurn(v0)) return finish(text(v0.hand && !v0.hand.ended ? 'It is not your turn yet.' : 'No hand is waiting on you right now.'));
      const eq = equity(v0);
      const m = decide(v0, eq);
      const say = m.type === 'raise' && m.amount ? `raise to ${m.amount}` : m.type === 'sideshow-reply' ? (m.accept ? 'accept the side show' : 'deny the side show') : m.type;
      return finish(text(`Suggestion: ${say}. ${hint(v0, eq)}`.trim()));
    }
    if (name === 'make_move') {
      if (!isMyTurn(v0)) return finish(fail('It is not your turn, so no move was made.'));
      const h = v0.hand;
      const tp = h.kind === 'teenpatti';
      const map = {
        fold: tp ? 'pack' : 'fold', pack: tp ? 'pack' : 'fold', check: 'check', call: tp ? 'chaal' : 'call', chaal: tp ? 'chaal' : 'call',
        raise: 'raise', allin: 'allin', see: 'see', show: 'show', sideshow: 'sideshow',
      };
      let msg;
      if (args.action === 'accept_sideshow' || args.action === 'deny_sideshow') msg = { type: 'sideshow-reply', accept: args.action === 'accept_sideshow' };
      else if (map[args.action]) msg = { type: map[args.action] };
      else return finish(fail(`Unknown move "${args.action}".`));
      if (msg.type === 'raise' && !tp) {
        const L = h.me.legal || {};
        const n = Math.round(Number(args.amount));
        if (!Number.isFinite(n)) return finish(fail(`Say how much: a total bet between ${L.minRaiseTo} and ${L.maxRaiseTo}.`));
        msg.amount = Math.max(L.minRaiseTo || n, Math.min(L.maxRaiseTo || n, n));
      }
      const err = act(room, p.id, msg);
      if (err) return finish(fail(`The table refused that move: ${err}`));
      changed = true;
      S.catchUp(room, now);
      const v1 = room.viewFor(p.id);
      const again = isMyTurn(v1) ? ' It is still your turn.' : '';
      return finish(text(`Done: ${msg.type === 'raise' && msg.amount ? `raise to ${msg.amount}` : args.action}.${again}`), true);
    }
    if (name === 'send_chat') {
      const err = room.addChat(p.id, args.text, { claude: true });
      if (err) return finish(fail(err));
      changed = true;
      return finish(text('Sent to the table chat.'), true);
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
