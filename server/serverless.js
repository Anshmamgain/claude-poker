'use strict';
// Claude Poker without a long-running server: every request loads the table from Redis, plays it
// forward to "now" (timeouts, run-outs, the next deal, AI turns), applies the action and saves it.
// Browsers poll for changes. Each player only ever receives their own view of the table.
const crypto = require('crypto');
const { Room } = require('./room');
const snap = require('./snapshot');
const { act } = require('./actions');
const { aiStep, aiDueAt } = require('./ai/lazy');
const store = require('./store');

const TTL = 7 * 24 * 3600; // tables nobody touches for a week are dropped
const PRESENT_MS = 30000; // a browser that has not checked in for 30 s shows as away
const K = {
  room: (c) => `cpoker:r:${c}`,
  ver: (c) => `cpoker:v:${c}`,
  due: (c) => `cpoker:d:${c}`,
  tok: (c, p) => `cpoker:t:${c}:${p}`,
  mail: (c, p) => `cpoker:m:${c}:${p}`,
  seen: (c) => `cpoker:s:${c}`,
  rtc: (c) => `cpoker:rtc:${c}`,
  lock: (c) => `cpoker:l:${c}`,
  claude: (hash) => `cpoker:ck:${hash}`, // a player's Claude link -> the seat it reads
};
const CLAUDE_TTL = 180 * 24 * 3600;
const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rand = (n) => crypto.randomBytes(n).toString('base64url').slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
const cleanId = (s) => String(s || '').replace(/[^\w-]/g, '').slice(0, 40);

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

function newCode() {
  let c = '';
  for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  return c;
}

async function withLock(code, fn) {
  for (let i = 0; i < 60; i++) {
    const [ok] = await store.pipeline([['SET', K.lock(code), rand(8), 'NX', 'PX', '6000']]);
    if (ok === 'OK') {
      try { return await fn(); } finally { await store.pipeline([['DEL', K.lock(code)]]).catch(() => {}); }
    }
    await sleep(40 + Math.random() * 60);
  }
  throw new HttpError(503, 'The table is busy. Try again.');
}

function presence(seenFlat) {
  const seen = {};
  for (let i = 0; i < (seenFlat || []).length; i += 2) seen[seenFlat[i]] = Number(seenFlat[i + 1]);
  return seen;
}

async function loadRoom(code, now) {
  const [json, seenFlat] = await store.pipeline([['GET', K.room(code)], ['HGETALL', K.seen(code)]]);
  if (!json) return null;
  const room = snap.load(json);
  const seen = presence(seenFlat);
  for (const p of room.players.values()) p.connected = p.ai || p.claudeSeat ? true : now - (seen[p.id] || 0) < PRESENT_MS;
  return room;
}

// Play the table forward: timers, run-outs, the next deal, AI turns. Returns true if anything changed.
function catchUp(room, now) {
  let changed = false;
  for (let i = 0; i < 200; i++) {
    const a = room.advance(now);
    const b = aiStep(room, now);
    if (!a && !b) break;
    changed = true;
  }
  return changed;
}

async function saveRoom(room, extra = []) {
  const due = [room.dueAt(), aiDueAt(room)].filter(Boolean);
  const ver = rand(8);
  await store.pipeline([
    ['SET', K.room(room.code), snap.save(room), 'EX', TTL],
    ['SET', K.ver(room.code), ver, 'EX', TTL],
    ['SET', K.due(room.code), due.length ? Math.min(...due) : 0, 'EX', TTL],
    ...extra,
  ]);
  return ver;
}

function stateFor(room, pid, sid, ver) {
  const p = room.get(pid);
  if (!p || p.kicked) return { kicked: true };
  if (sid && p.sid && p.sid !== sid) return { replaced: true };
  return { v: ver, state: room.viewFor(pid) };
}

function auth(room, pid, token) {
  const p = room && room.get(pid);
  if (!p || p.token !== token) throw new HttpError(403, 'Rejoin the table');
  if (p.kicked) throw new HttpError(403, 'The host removed you from this table.', { kicked: true });
  return p;
}

// ---------------------------------------------------------------------------
const ops = {
  async create(body, now) {
    const name = String(body.table || '').trim().slice(0, 40) || 'Poker Night';
    for (let i = 0; i < 20; i++) {
      const code = newCode();
      const room = new Room({ code, name });
      room.lazy = true;
      const p = room.addPlayer(body.name);
      p.sid = rand(10);
      const [ok] = await store.pipeline([['SET', K.room(code), snap.save(room), 'NX', 'EX', TTL]]);
      if (ok !== 'OK') continue;
      const ver = await saveRoom(room, [
        ['SET', K.tok(code, p.id), p.token, 'EX', TTL],
        ['HSET', K.seen(code), p.id, now], ['EXPIRE', K.seen(code), TTL],
      ]);
      return { ok: true, code, playerId: p.id, token: p.token, sid: p.sid, ...stateFor(room, p.id, p.sid, ver) };
    }
    throw new HttpError(500, 'Could not start a table');
  },

  async join(body, now) {
    const code = cleanCode(body.code);
    if (!code) return { error: 'No table with that code. Check the link or ask the host for a new one.' };
    return withLock(code, async () => {
      const room = await loadRoom(code, now);
      if (!room) return { error: 'No table with that code. Check the link or ask the host for a new one.' };
      catchUp(room, now);
      let p = body.playerId && room.get(cleanId(body.playerId));
      if (p && p.token !== body.token) p = null;
      if (p && p.kicked) return { error: 'The host removed you from this table.' };
      if (!p) {
        if (!body.name || !String(body.name).trim()) return { needName: true, name: room.name };
        p = room.addPlayer(body.name);
      }
      p.connected = true;
      p.sid = rand(10);
      catchUp(room, now);
      const ver = await saveRoom(room, [
        ['SET', K.tok(code, p.id), p.token, 'EX', TTL],
        ['HSET', K.seen(code), p.id, now], ['EXPIRE', K.seen(code), TTL],
      ]);
      return { ok: true, code, playerId: p.id, token: p.token, sid: p.sid, ...stateFor(room, p.id, p.sid, ver) };
    });
  },

  async peek(body, now) {
    const code = cleanCode(body.code);
    const room = code && await loadRoom(code, now);
    if (!room) return { error: 'No table with that code.' };
    return { ok: true, name: room.name, players: [...room.players.values()].filter((p) => !p.kicked && p.connected && !p.ai).length };
  },

  async act(body, now) {
    const code = cleanCode(body.code);
    const pid = cleanId(body.playerId);
    const msg = body.msg && typeof body.msg === 'object' ? body.msg : {};
    return withLock(code, async () => {
      const room = await loadRoom(code, now);
      if (!room) throw new HttpError(404, 'This table has closed.');
      const p = auth(room, pid, body.token);
      if (body.sid && p.sid && p.sid !== body.sid) return { replaced: true };
      catchUp(room, now);
      let kicked = null;
      const err = act(room, pid, msg, { onKick: (k) => { kicked = k; } });
      catchUp(room, now);
      const extra = kicked ? [['DEL', K.tok(code, kicked)]] : [];
      const ver = await saveRoom(room, extra);
      return { ...(err ? { error: err } : { ok: true }), ...stateFor(room, pid, body.sid, ver) };
    });
  },

  // The cheap path browsers hit about once a second: one Redis read when nothing changed.
  async poll(body, now) {
    const code = cleanCode(body.code);
    const pid = cleanId(body.playerId);
    const [[ver, due, tok, mail]] = await store.pipeline([['MGET', K.ver(code), K.due(code), K.tok(code, pid), K.mail(code, pid)]]);
    if (!ver) return { gone: true };
    if (!tok || tok !== body.token) return { kicked: true };
    const out = {};
    const cmds = [];
    if (body.ping) cmds.push(['HSET', K.seen(code), pid, now], ['EXPIRE', K.seen(code), TTL]);
    if (mail) cmds.push(['GETDEL', K.mail(code, pid)]);
    if (cmds.length) {
      const res = await store.pipeline(cmds);
      const got = mail ? res[res.length - 1] : null;
      if (got) out.mail = got.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    }
    if (Number(due) && Number(due) <= now) {
      Object.assign(out, await withLock(code, async () => {
        const room = await loadRoom(code, now);
        if (!room) return { gone: true };
        const v2 = catchUp(room, now) ? await saveRoom(room) : (await store.pipeline([['GET', K.ver(code)]]))[0];
        return stateFor(room, pid, body.sid, v2);
      }));
    } else if (ver !== body.v) {
      const room = await loadRoom(code, now);
      if (!room) return { gone: true };
      Object.assign(out, stateFor(room, pid, body.sid, ver));
    }
    return out;
  },

  // Video: who is already in the call. The newcomer calls each of them.
  async rtc(body, now) {
    const code = cleanCode(body.code);
    const pid = cleanId(body.playerId);
    await checkToken(code, pid, body.token);
    const [, , , rtcFlat, seenFlat] = await store.pipeline([
      ['HSET', K.rtc(code), pid, now], ['EXPIRE', K.rtc(code), TTL],
      ['HSET', K.seen(code), pid, now],
      ['HGETALL', K.rtc(code)], ['HGETALL', K.seen(code)],
    ]);
    const inCall = presence(rtcFlat);
    const seen = presence(seenFlat);
    const peers = Object.keys(inCall).filter((id) => id !== pid && now - (seen[id] || 0) < PRESENT_MS);
    return { ok: true, peers };
  },

  // Video: offers, answers and network candidates, passed from one browser to another.
  async signal(body) {
    const code = cleanCode(body.code);
    const pid = cleanId(body.playerId);
    await checkToken(code, pid, body.token);
    const batch = Array.isArray(body.batch) ? body.batch.slice(0, 60) : [];
    const cmds = [];
    for (const m of batch) {
      const to = cleanId(m && m.to);
      const line = JSON.stringify({ from: pid, data: m.data });
      if (!to || line.length > 20000) continue;
      cmds.push(['APPEND', K.mail(code, to), `${line}\n`], ['EXPIRE', K.mail(code, to), 120]);
    }
    if (cmds.length) await store.pipeline(cmds);
    return { ok: true };
  },

  // Sent when a tab closes, so the others see the player as away straight away.
  async leave(body) {
    const code = cleanCode(body.code);
    const pid = cleanId(body.playerId);
    await checkToken(code, pid, body.token);
    await store.pipeline([['HDEL', K.seen(code), pid], ['HDEL', K.rtc(code), pid], ['SET', K.ver(code), rand(8), 'EX', TTL]]);
    return { ok: true };
  },

  // A player's Claude link. It points at the Claude seat that player added: Claude plays that seat.
  // The key lives in their browser and in their Claude connector settings; Redis keeps only its hash.
  // Seating a Claude at another table re-points the same key.
  async 'claude-key'(body, now) {
    const code = cleanCode(body.code);
    const pid = cleanId(body.playerId);
    await checkToken(code, pid, body.token);
    const room = await loadRoom(code, now);
    const seat = room && [...room.players.values()].find((p) => p.claudeSeat && p.ownerId === pid && !p.kicked);
    if (!seat) return { error: 'Seat your Claude at the table first.' };
    let key = typeof body.claudeKey === 'string' && /^[\w-]{24,64}$/.test(body.claudeKey) ? body.claudeKey : null;
    if (key) {
      const [known] = await store.pipeline([['GET', K.claude(hashKey(key))]]);
      if (!known) key = null;
    }
    if (!key) key = rand(32);
    await store.pipeline([['SET', K.claude(hashKey(key)), JSON.stringify({ code, playerId: seat.id, ownerId: pid }), 'EX', CLAUDE_TTL]]);
    return { ok: true, key, seat: seat.id };
  },

  async ice() {
    const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
    if (process.env.TURN_URLS) {
      list.push({ urls: process.env.TURN_URLS.split(','), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
    }
    return { iceServers: list };
  },

  // Daily cron: one write keeps a free Redis database from being archived for inactivity.
  async keepalive(body, now) {
    await store.pipeline([['SET', 'cpoker:alive', now]]);
    return { ok: true };
  },
};

async function checkToken(code, pid, token) {
  const [tok] = await store.pipeline([['GET', K.tok(code, pid)]]);
  if (!tok || tok !== token) throw new HttpError(403, 'Rejoin the table');
}

async function handle(op, body) {
  const fn = Object.prototype.hasOwnProperty.call(ops, op) ? ops[op] : null;
  if (!fn) return { status: 404, json: { error: 'Unknown request' } };
  // On Vercel the in-memory fallback would split tables across instances, so refuse instead.
  if (store.usingMemory && process.env.VERCEL && op !== 'ice') {
    return { status: 503, json: { error: 'Claude Poker is not connected to its database yet. Try again soon.' } };
  }
  try {
    return { status: 200, json: await fn(body || {}, Date.now()) };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, json: { error: e.message, ...(e.extra || {}) } };
    console.error('claude-poker api error', op, e);
    return { status: 500, json: { error: 'Something went wrong on the server' } };
  }
}

module.exports = { handle, K, CLAUDE_TTL, hashKey, withLock, loadRoom, saveRoom, catchUp, HttpError };
