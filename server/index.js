'use strict';
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Room } = require('./room');
const { AiSeat } = require('./ai/seat');
const { act } = require('./actions');

// Local secrets (GEMINI_API_KEY for the AI player's voice) can live in a gitignored .env next to package.json.
try {
  for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
} catch (e) { /* no .env, fine */ }

const PORT = Number(process.env.PORT) || 7890;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'rooms.json');
const PUBLIC = path.join(__dirname, '..', 'public');
// The game lives under a path (anshmamgain.com/claudepoker). Set BASE_PATH='' to serve it at the root.
const BASE = (process.env.BASE_PATH ?? '/claudepoker').replace(/\/+$/, '');
// When the page is served through another site's rewrite, the browser opens the socket straight to this server.
const SOCKET_URL = (process.env.PUBLIC_SOCKET_URL || '').replace(/\/+$/, '');
const ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, {
  path: `${BASE}/socket.io`,
  pingInterval: 10000,
  pingTimeout: 20000,
  ...(ORIGINS.length ? { cors: { origin: ORIGINS } } : {}),
});

const rooms = new Map();

// ---- persistence: rooms survive a restart (the hand in progress is refunded) ----
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${DATA_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify([...rooms.values()].map((r) => r.toJSON())));
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) { console.error('save failed', e); }
  }, 800);
}

function wire(room) {
  room.onChange = scheduleSave;
  let queued = false;
  room.broadcast = () => {
    room.lastActive = Date.now();
    if (queued) return;
    queued = true;
    setImmediate(() => {
      queued = false;
      const ids = io.sockets.adapter.rooms.get(room.code);
      if (ids) {
        for (const sid of ids) {
          const s = io.sockets.sockets.get(sid);
          if (s && s.data.pid) s.emit('state', room.viewFor(s.data.pid));
        }
      }
      if (room.ai) for (const a of [...room.ai.values()]) a.onState();
      scheduleSave();
    });
  };
  room.ai = new Map();
  for (const p of room.players.values()) if (p.ai && !p.kicked) startAi(room, p.id);
  return room;
}

function startAi(room, pid) {
  if (room.ai.has(pid)) return room.ai.get(pid);
  const a = new AiSeat(room, pid, { act: performAct, apiKey: process.env.GEMINI_API_KEY });
  room.ai.set(pid, a);
  setImmediate(() => a.onState());
  return a;
}

function loadRooms() {
  try {
    const list = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const weekAgo = Date.now() - 7 * 864e5;
    for (const d of list) {
      if ((d.lastActive || d.createdAt) < weekAgo) continue;
      rooms.set(d.code, wire(Room.fromJSON(d, {})));
    }
    console.log(`restored ${rooms.size} table(s)`);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('could not load saved tables', e.message);
  }
}

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}

// ---- ICE servers: STUN always, TURN if configured (needed behind strict mobile NATs) ----
let cfIce = { at: 0, servers: null };
async function iceServers() {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (process.env.TURN_URLS) {
    list.push({ urls: process.env.TURN_URLS.split(','), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  }
  // Our own coturn (use-auth-secret): short-lived credentials signed with the shared secret.
  if (process.env.TURN_SECRET && process.env.TURN_HOST) {
    const username = `${Math.floor(Date.now() / 1000) + 24 * 3600}:poker`;
    const credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
    const h = process.env.TURN_HOST;
    list.push({ urls: [`turn:${h}:3478?transport=udp`, `turn:${h}:3478?transport=tcp`], username, credential });
  }
  if (process.env.CF_TURN_KEY_ID && process.env.CF_TURN_API_TOKEN) {
    if (!cfIce.servers || Date.now() - cfIce.at > 6 * 3600e3) {
      try {
        const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${process.env.CF_TURN_KEY_ID}/credentials/generate-ice-servers`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.CF_TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: 86400 }),
        });
        const j = await r.json();
        cfIce = { at: Date.now(), servers: j.iceServers };
      } catch (e) { console.error('cloudflare TURN failed', e.message); }
    }
    if (cfIce.servers) list.push(...[].concat(cfIce.servers));
  }
  return list;
}

// The page carries its base path and socket address, so it works at any path and behind a rewrite.
const CONFIG = JSON.stringify({ base: BASE, socket: SOCKET_URL }).replace(/</g, '\\u003c');
function page(req, res) {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')
    .replaceAll('%BASE%', BASE)
    .replace('<!--CONFIG-->', `<script>window.POKER_CONFIG=${CONFIG}</script>`)
    .replace('<!--ANALYTICS-->', '');
  res.set('Cache-Control', 'no-cache').type('html').send(html);
}

const site = express.Router();
site.get('/api/ice', async (req, res) => res.set('Cache-Control', 'no-store').json({ iceServers: await iceServers() }));
site.get('/healthz', (req, res) => res.set('Cache-Control', 'no-store').json({
  ok: true,
  tables: rooms.size,
  liveHands: [...rooms.values()].filter((r) => r.hand && !r.hand.ended).length,
}));
site.get(['/', '/index.html', '/t/:code'], page);
site.use(express.static(PUBLIC, { maxAge: 0, index: false }));
app.use(BASE || '/', site);
if (BASE) app.get('/', (req, res) => res.redirect(`${BASE}/`));

// ---- sockets ----
function socketsOf(room, pid) {
  const ids = io.sockets.adapter.rooms.get(room.code) || new Set();
  return [...ids].map((sid) => io.sockets.sockets.get(sid)).filter((s) => s && (!pid || s.data.pid === pid));
}

// Every table action goes through server/actions.js, from people and from AI players alike.
function performAct(room, pid, msg = {}, socket = null) {
  return act(room, pid, msg, {
    onKick: (kicked) => { for (const s of socketsOf(room, kicked)) { s.emit('kicked'); s.data.pid = null; s.disconnect(true); } },
    onAiAdded: (aiPid) => startAi(room, aiPid),
    onBecomeAi: (aiPid) => { if (socket) { socket.data.pid = null; socket.leave(room.code); } startAi(room, aiPid); },
  });
}

io.on('connection', (socket) => {
  const reply = (cb, payload) => { if (typeof cb === 'function') cb(payload); };

  function attach(room, player) {
    // One live tab per player: the newest wins.
    for (const old of socketsOf(room, player.id)) {
      if (old.id !== socket.id) { old.emit('replaced'); old.data.pid = null; old.leave(room.code); old.disconnect(true); }
    }
    socket.data.code = room.code;
    socket.data.pid = player.id;
    socket.join(room.code);
    player.connected = true;
    room.broadcast();
  }

  socket.on('create', ({ table, name } = {}, cb) => {
    const code = newCode();
    const room = wire(new Room({ code, name: String(table || '').trim().slice(0, 40) || 'Poker Night' }));
    rooms.set(code, room);
    const p = room.addPlayer(name);
    attach(room, p);
    room.save();
    reply(cb, { ok: true, code, playerId: p.id, token: p.token });
  });

  socket.on('join', ({ code, name, playerId, token } = {}, cb) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return reply(cb, { error: 'No table with that code. Check the link or ask the host for a new one.' });
    let p = playerId && room.get(playerId);
    if (p && p.token !== token) p = null;
    if (p && p.kicked) return reply(cb, { error: 'The host removed you from this table.' });
    if (!p) {
      if (!name || !String(name).trim()) return reply(cb, { needName: true, name: room.name });
      p = room.addPlayer(name);
    }
    attach(room, p);
    reply(cb, { ok: true, code: room.code, playerId: p.id, token: p.token });
  });

  socket.on('peek', ({ code } = {}, cb) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    reply(cb, room ? { ok: true, name: room.name, players: [...room.players.values()].filter((p) => !p.kicked && p.connected).length } : { error: 'No table with that code.' });
  });

  socket.on('act', (msg = {}, cb) => {
    const room = rooms.get(socket.data.code);
    const pid = socket.data.pid;
    if (!room || !pid || !room.get(pid)) return reply(cb, { error: 'Rejoin the table' });
    const err = performAct(room, pid, msg, socket);
    reply(cb, err ? { error: err } : { ok: true });
    room.broadcast();
  });

  // ---- talking to an AI player (Gemini Live, relayed through the server so its cards never reach the browser) ----
  socket.on('ai-voice', ({ on, pid: aiPid } = {}, cb) => {
    const room = rooms.get(socket.data.code);
    const pid = socket.data.pid;
    if (!room || !pid) return reply(cb, { error: 'Join the table first' });
    const a = aiPid ? room.ai.get(aiPid) : [...room.ai.values()][0];
    if (!a) return reply(cb, { error: 'There is no AI player at this table' });
    if (on) a.attachVoice(socket); else a.detachVoice(socket);
    reply(cb, { ok: true });
  });

  socket.on('ai-mic', (buf) => {
    const room = rooms.get(socket.data.code);
    if (!room || !buf) return;
    for (const a of room.ai.values()) if (a.voiceSocket === socket && a.live) a.live.sendAudio(Buffer.from(buf));
  });

  // ---- WebRTC signalling (mesh: the newcomer calls everyone already in the call) ----
  socket.on('rtc-ready', () => {
    const room = rooms.get(socket.data.code);
    const pid = socket.data.pid;
    if (!room || !pid) return;
    socket.data.rtc = true;
    const peers = socketsOf(room).filter((s) => s.data.rtc && s.data.pid && s.data.pid !== pid).map((s) => s.data.pid);
    socket.emit('rtc-peers', [...new Set(peers)]);
  });

  socket.on('rtc-signal', ({ to, data } = {}) => {
    const room = rooms.get(socket.data.code);
    const pid = socket.data.pid;
    if (!room || !pid || !to) return;
    for (const s of socketsOf(room, to)) if (s.data.rtc) s.emit('rtc-signal', { from: pid, data });
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.code);
    if (room) for (const a of room.ai.values()) if (a.voiceSocket === socket) a.detachVoice(socket);
    const pid = socket.data.pid;
    if (!room || !pid) return;
    if (socket.data.rtc) socket.to(room.code).emit('rtc-peer-left', { id: pid });
    const still = socketsOf(room, pid).some((s) => s.id !== socket.id);
    const p = room.get(pid);
    if (p && !still && !p.ai) { p.connected = false; p.media = { mic: false, cam: false }; }
    room.broadcast();
  });
});

// Tables nobody has touched for a week are dropped (ledger included), so memory never fills up.
setInterval(() => {
  const weekAgo = Date.now() - 7 * 864e5;
  for (const [code, r] of rooms) {
    const anyoneHere = [...r.players.values()].some((p) => p.connected);
    if (!anyoneHere && (r.lastActive || r.createdAt) < weekAgo) { if (r.hand) r.hand.destroy(); rooms.delete(code); scheduleSave(); }
  }
}, 3600e3).unref();

loadRooms();
server.listen(PORT, process.env.BIND || '0.0.0.0', () => console.log(`Claude Poker running on http://localhost:${PORT}${BASE}/`));
