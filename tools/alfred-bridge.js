'use strict';
// Alfred's seat: lets Claude play at a local Claude Poker table from the chat.
// It joins the table like any browser player and only ever sees Alfred's own cards.
//
//   node tools/alfred-bridge.js        (the game server must be running on :7890)
//
//   curl -s localhost:7891/state                 table as Alfred sees it
//   curl -s localhost:7891/wait                  blocks until it is Alfred's turn (or someone chats)
//   curl -s 'localhost:7891/act?type=call'       any table action: fold check call raise(&amount=) allin,
//                                                pack chaal see show sideshow sideshow-reply(&accept=1) buyin(&amount=)
//   curl -s 'localhost:7891/say?text=gg'         table chat
const http = require('http');
const fs = require('fs');
const path = require('path');
const { io } = require('socket.io-client');

const SERVER = process.env.CLAUDE POKER_URL || 'http://localhost:7890';
const PORT = Number(process.env.BRIDGE_PORT) || 7891;
const NAME = process.env.BOT_NAME || 'Alfred';
const TABLE = process.env.TABLE_NAME || 'Late night with Alfred';
const CREDS = path.join(__dirname, '..', 'data', 'alfred.json');

let creds = null;
try { creds = JSON.parse(fs.readFileSync(CREDS, 'utf8')); } catch { /* first run */ }
const saveCreds = () => { fs.mkdirSync(path.dirname(CREDS), { recursive: true }); fs.writeFileSync(CREDS, JSON.stringify(creds)); };

let state = null;
const waiters = new Set();
let seenChatAt = Date.now();

// ---- per-hand action history (the server keeps only each player's last action) ----
let curHand = 0;
let history = [];
let lastSeen = new Map(); // id -> { act, stack }
let lastBoard = 0;
let recapped = 0;
let lastRecap = null;

const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
const card = (c) => (c ? `${c[0] === 'T' ? '10' : c[0]}${SUIT[c[1]]}` : '??');
const cards = (list) => (list && list.length ? list.map(card).join(' ') : '-');
const nameOf = (s, id) => (s.players.find((p) => p.id === id) || {}).name || '?';

function track(s) {
  const h = s.hand;
  if (!h) return;
  if (s.handNo !== curHand) {
    curHand = s.handNo;
    history = [`Hand ${s.handNo}: ${s.variants[h.variant]}, dealer ${nameOf(s, s.seats[h.dealerSeat])}`];
    lastSeen = new Map();
    lastBoard = 0;
  }
  const boardMoved = h.kind === 'flop' && h.board.length !== lastBoard;
  for (const p of h.players) {
    const prev = lastSeen.get(p.id);
    const drop = prev ? prev.stack - p.stack : 0;
    if (p.lastAction && (!prev || p.lastAction !== prev.act || drop > 0)) history.push(`${nameOf(s, p.id)}: ${p.lastAction}`);
    // The call that closes a street is wiped when the next card comes, so recover it from the stack.
    else if (boardMoved && drop > 0 && !p.lastAction) history.push(`${nameOf(s, p.id)}: Call ${drop}`);
    lastSeen.set(p.id, { act: p.lastAction, stack: p.stack });
  }
  if (boardMoved) {
    history.push(`${{ 3: 'Flop', 4: 'Turn', 5: 'River' }[h.board.length] || 'Board'}: ${cards(h.board)}`);
    lastBoard = h.board.length;
  }
  if (h.ended && recapped !== s.handNo) {
    recapped = s.handNo;
    if (h.result && h.result.message) history.push(`Result: ${h.result.message}`);
    for (const p of h.players) {
      if (p.cards && p.cards[0] && p.id !== s.me) {
        const hn = h.result && h.result.hands && h.result.hands[p.id];
        history.push(`${nameOf(s, p.id)} showed ${cards(p.cards)}${hn ? ` (${hn})` : ''}`);
      }
    }
    if (h.me && h.me.cards) history.push(`Alfred had ${cards(h.me.cards)}${h.me.handName ? ` (${h.me.handName})` : ''}`);
    lastRecap = history.slice();
  }
}

// ---- what wakes Alfred up ----
function myTurn(s) {
  const h = s && s.hand;
  return !!(h && !h.ended && h.me && (h.me.legal || h.me.sideShowRequest));
}
function busted(s) {
  if (!s) return false;
  const me = s.players.find((p) => p.id === s.me);
  return !!(me && me.seat !== null && me.stack === 0 && !me.pendingChips && !(s.hand && !s.hand.ended && s.hand.inHand) && !me.requested);
}
function newChat(s) {
  return !!(s && s.chat.some((c) => c.from !== s.me && c.at > seenChatAt));
}
function wakeReason(s) {
  if (myTurn(s)) return 'YOUR TURN';
  if (busted(s)) return 'YOU ARE OUT OF CHIPS (buy in again or stand up)';
  const me = s && s.players.find((p) => p.id === s.me);
  if (me && me.sitOut) return 'YOU ARE SITTING OUT';
  if (newChat(s)) return 'NEW CHAT';
  return null;
}

// ---- the table as text, from Alfred's seat only ----
function summary(s, reason) {
  if (!s) return 'Not connected to the table yet.';
  const out = [];
  const st = s.settings;
  const game = s.variants[st.variant];
  const stakes = (st.variant === 'holdem' || st.variant === 'omaha') ? `blinds ${st.sb}/${st.bb}` : `boot ${st.boot}`;
  out.push(`${reason ? `>>> ${reason} <<<\n` : ''}Table ${s.code} "${s.name}" | next game: ${game}, ${stakes} | host: ${nameOf(s, s.hostId)}${s.paused ? ' | PAUSED' : ''}`);
  const h = s.hand;
  const live = h && !h.ended;
  if (h) {
    out.push(`Hand ${s.handNo} (${s.variants[h.variant]})${h.ended ? ' is over' : ''}${h.kind === 'flop' ? ` | street: ${h.street}` : ` | stake: ${h.stake}`} | pot: ${h.totalPot}`);
    if (h.kind === 'flop') out.push(`Board: ${cards(h.board)}`);
  } else {
    out.push('No hand running.');
  }
  if (s.nextHandAt) out.push(`Next hand in ${Math.max(0, Math.round((s.nextHandAt - Date.now()) / 1000))}s`);
  out.push('Players:');
  for (const p of s.players) {
    if (p.seat === null) { out.push(`  ${p.name} (watching${p.connected ? '' : ', offline'})`); continue; }
    const hp = h && h.players.find((x) => x.id === p.id);
    const bits = [`  ${p.name}${p.id === s.me ? ' (YOU)' : ''}: seat ${p.seat}, stack ${p.stack}`];
    if (p.pendingChips) bits.push(`+${p.pendingChips} after this hand`);
    if (hp) {
      if (h.dealerSeat === p.seat) bits.push('dealer');
      if (h.kind === 'flop' && hp.bet) bits.push(`bet ${hp.bet} this street`);
      if (h.kind === 'teenpatti') bits.push(hp.seen ? 'seen' : 'blind', `put in ${hp.contrib}`);
      if (hp.lastAction) bits.push(`last: ${hp.lastAction}`);
      if (hp.folded) bits.push('FOLDED');
      if (hp.allIn) bits.push('ALL-IN');
      if (p.id !== s.me && hp.cards && hp.cards[0]) bits.push(`shows ${cards(hp.cards)}`);
    } else if (live) bits.push('not in this hand');
    if (p.sitOut) bits.push('sitting out');
    if (!p.connected) bits.push('offline');
    out.push(bits.join(', '));
  }
  if (h && h.me) {
    if (h.kind === 'teenpatti' && !h.me.seen) out.push('Your cards: not looked at yet (blind)');
    else if (h.me.cards) out.push(`Your cards: ${cards(h.me.cards)}${h.me.handName ? `  -> ${h.me.handName}` : ''}`);
  }
  if (live && h.me && h.me.legal) {
    const L = h.me.legal;
    const opts = [];
    if (h.kind === 'flop') {
      opts.push(L.canCheck ? 'check' : `call ${L.toCall}`);
      if (L.canRaise) opts.push(`raise amount=${L.minRaiseTo}..${L.maxRaiseTo} (raise TO, total this street)`);
      opts.push(`allin (${L.stack + L.bet} total)`, 'fold');
      out.push(`Your options: ${opts.join(' | ')}  [your bet this street ${L.bet}, stack ${L.stack}]`);
    } else {
      if (!L.seen) opts.push('see (look at cards first; costs nothing now, but seen players pay double)');
      if (L.canChaal) opts.push(`chaal ${L.chaal}`);
      if (L.canRaise) opts.push(`raise ${L.raise} (doubles the stake)`);
      if (L.allIn) opts.push(`allin ${L.allIn}`);
      if (L.canShow) opts.push(`show (costs ${L.showCost})`);
      if (L.canSideShow) opts.push(`sideshow with ${nameOf(s, L.sideShowTarget)}`);
      opts.push('pack');
      out.push(`Your options: ${opts.join(' | ')}  [stack ${L.stack}]`);
    }
  }
  if (h && h.me && h.me.sideShowRequest) out.push(`${nameOf(s, h.me.sideShowRequest.fromId)} asks you for a side show: act type=sideshow-reply accept=1 or accept=0`);
  if (live && h.toActId && h.toActId !== s.me) out.push(`Waiting on ${nameOf(s, h.toActId)}`);
  if (h && history.length) out.push('This hand:', ...history.map((l) => `  ${l}`));
  if (lastRecap && (!h || s.handNo !== recapped)) out.push('Last hand:', ...lastRecap.map((l) => `  ${l}`));
  const chat = s.chat.filter((c) => c.at > seenChatAt - 1).slice(-8);
  if (chat.length) out.push('Chat:', ...chat.map((c) => `  ${c.name}: ${c.text}`));
  const led = s.ledger.rows.map((r) => `${r.name} ${r.net >= 0 ? '+' : ''}${r.net}`).join(', ');
  if (led) out.push(`Ledger (net chips): ${led}`);
  return out.join('\n');
}

// ---- socket ----
const socket = io(SERVER, { path: `${process.env.BASE_PATH ?? '/claudepoker'}/socket.io`, transports: ['websocket'], reconnection: true });
let nextState = [];
socket.on('state', (s) => {
  state = s;
  track(s);
  handOver(s);
  const fire = nextState; nextState = [];
  for (const f of fire) f();
  for (const w of [...waiters]) if (wakeReason(s)) { waiters.delete(w); w(); }
});
socket.on('replaced', () => console.log('another tab took Alfred\'s seat'));
socket.on('kicked', () => { console.log('Alfred was removed by the host'); creds = null; });

const ack = (ev, msg) => socket.timeout(8000).emitWithAck(ev, msg).catch(() => ({ error: 'Server did not answer' }));
const freshState = () => new Promise((r) => { const t = setTimeout(r, 1200); nextState.push(() => { clearTimeout(t); r(); }); });

async function act(msg) {
  const wait = freshState();
  const res = await ack('act', msg);
  await wait;
  return res;
}

// Ansh runs the night: the first other person to join becomes host.
let handing = false;
function handOver(s) {
  if (handing || !creds || creds.handedOver || !s.isHost) return;
  const other = s.players.find((p) => p.id !== s.me && p.connected);
  if (!other) return;
  handing = true;
  ack('act', { type: 'make-host', pid: other.id }).then((r) => {
    handing = false;
    if (!r.error) { creds.handedOver = true; saveCreds(); console.log(`host handed to ${other.name}`); }
  });
}

socket.on('connect', async () => {
  if (creds) {
    const r = await ack('join', { code: creds.code, playerId: creds.playerId, token: creds.token });
    if (r.ok) { console.log(`rejoined table ${creds.code}`); return; }
    console.log('saved table is gone, starting a new one');
  }
  const r = await ack('create', { table: TABLE, name: NAME });
  if (!r.ok) { console.error('could not create a table', r); return; }
  creds = { code: r.code, playerId: r.playerId, token: r.token, handedOver: false };
  saveCreds();
  await act({ type: 'settings', patch: { turnTime: 0, autoApprove: true } });
  const sat = await act({ type: 'sit', seat: 4, amount: 1000 });
  console.log(`TABLE ${r.code} ready at ${SERVER}/t/${r.code}`, sat.error || 'Alfred seated with 1000');
});
socket.on('disconnect', (why) => console.log('disconnected:', why));

// ---- HTTP for the chat side ----
function send(res, text, code = 200) { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(`${text}\n`); }
function markSeen() { seenChatAt = Date.now(); }

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const q = Object.fromEntries(u.searchParams);
  try {
    if (u.pathname === '/state') { const t = summary(state, wakeReason(state)); markSeen(); return send(res, t); }
    if (u.pathname === '/code') return send(res, creds ? `${SERVER}/t/${creds.code}` : 'no table yet');
    if (u.pathname === '/wait') {
      const ms = Math.min(Number(q.timeout || 1500), 3000) * 1000;
      if (!wakeReason(state)) {
        await new Promise((resolve) => {
          const t = setTimeout(() => { waiters.delete(done); resolve(); }, ms);
          function done() { clearTimeout(t); resolve(); }
          waiters.add(done);
          res.on('close', () => { if (!res.writableEnded) { waiters.delete(done); clearTimeout(t); resolve(); } });
        });
      }
      const t = summary(state, wakeReason(state) || 'NOTHING NEW (wait timed out)');
      markSeen();
      return send(res, t);
    }
    if (u.pathname === '/say') {
      const r = await act({ type: 'chat', text: q.text || '' });
      return send(res, r.error ? `ERROR: ${r.error}` : 'sent');
    }
    if (u.pathname === '/act') {
      const msg = { type: q.type };
      if (q.amount !== undefined) msg.amount = Number(q.amount);
      if (q.accept !== undefined) msg.accept = q.accept === '1' || q.accept === 'true';
      if (q.value !== undefined) msg.value = q.value === '1' || q.value === 'true';
      if (q.seat !== undefined) msg.seat = Number(q.seat);
      if (q.notes !== undefined) msg.notes = q.notes;
      const r = await act(msg);
      const t = `${r.error ? `ERROR: ${r.error}` : `OK: ${q.type}${q.amount ? ` ${q.amount}` : ''}`}\n\n${summary(state, wakeReason(state))}`;
      markSeen();
      return send(res, t);
    }
    send(res, 'unknown path', 404);
  } catch (e) {
    send(res, `ERROR: ${e.message}`, 500);
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Alfred bridge on http://127.0.0.1:${PORT}`));
