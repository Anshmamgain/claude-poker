'use strict';
// An AI player at the table. It plays through the same rules as everyone else and only sees its own view.
// With voice on, Gemini Live talks with the human and makes the moves through a tool.
// With voice off (or if the model stalls), a simple equity-based strategy plays so the game never waits.
const { Narrator } = require('./narrator');
const { equity, hint, decide } = require('./brain');
const { GeminiLive } = require('./gemini-live');

const MODEL = process.env.GEMINI_LIVE_MODEL || 'gemini-3.8-live';
const VOICE = process.env.GEMINI_LIVE_VOICE || 'Charon';
const VOICE_TURN_MS = 35000;

const TOOLS = [
  {
    name: 'make_move',
    description: 'Make your move at the table. Only use it when a [TABLE] message says it is your turn.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          enum: ['fold', 'check', 'call', 'raise', 'allin', 'see', 'chaal', 'pack', 'show', 'sideshow', 'accept_sideshow', 'deny_sideshow'],
          description: "Hold'em and Omaha: fold, check, call, raise, allin. Teen Patti: see, chaal, raise, pack, show, sideshow, allin, accept_sideshow, deny_sideshow.",
        },
        amount: { type: 'INTEGER', description: "Hold'em and Omaha raise only: your TOTAL bet for this street (not the extra amount)." },
      },
      required: ['action'],
    },
  },
  {
    name: 'look_at_table',
    description: 'Read the current table: your cards, the board, stacks, the pot, and your options.',
  },
];

function describe(msg) {
  if (msg.type === 'raise' && msg.amount) return `raise to ${msg.amount}`;
  if (msg.type === 'sideshow-reply') return msg.accept ? 'accept the side show' : 'deny the side show';
  return msg.type;
}

class AiSeat {
  constructor(room, pid, { act, apiKey }) {
    this.room = room;
    this.pid = pid;
    this.act = act; // (room, pid, msg) => error string or null
    this.apiKey = apiKey;
    this.narrator = new Narrator();
    this.turnKey = null;
    this.timer = null;
    this.sentLines = 0;
    this.sentHand = 0;
    this.rebuyHand = -1;
    this.voiceSocket = null;
    this.live = null;
    this.caption = '';
    this.dead = false;
  }

  get name() { return (this.room.get(this.pid) || {}).name || 'Alfred'; }
  view() { return this.room.viewFor(this.pid); }
  voiceOn() { return !!(this.live && this.voiceSocket); }

  // Called after every table update.
  onState() {
    if (this.dead) return;
    const p = this.room.get(this.pid);
    if (!p || p.kicked) { this.destroy(); return; }
    const v = this.view();
    this.narrator.update(v);
    this.housekeeping(v, p);
    const myTurn = this.isMyTurn(v);
    if (!myTurn) this.pushContext(v);
    this.checkTurn(v, myTurn);
  }

  isMyTurn(v) {
    const h = v.hand;
    return !!(h && !h.ended && h.me && (h.me.legal || h.me.sideShowRequest));
  }

  housekeeping(v, p) {
    if (p.seat === null) return;
    if (p.sitOut) this.room.setSitOut(this.pid, false);
    const inHand = this.room.inLiveHand(this.pid);
    const asked = this.room.requests.some((r) => r.playerId === this.pid);
    if (p.stack === 0 && !p.pendingChips && !inHand && !asked && this.rebuyHand !== this.room.handNo) {
      this.rebuyHand = this.room.handNo;
      const err = this.act(this.room, this.pid, { type: 'buyin', amount: this.room.settings.buyIn });
      if (!err) { this.room.addChat(this.pid, `Rebuying for ${this.room.settings.buyIn}. Again.`); this.room.broadcast(); }
    }
  }

  // Keep the voice model up to date with what happens while it waits.
  pushContext(v) {
    if (!this.voiceOn()) return;
    if (this.narrator.hand !== this.sentHand) { this.sentHand = this.narrator.hand; this.sentLines = 0; }
    const lines = this.narrator.history.slice(this.sentLines);
    if (!lines.length) return;
    this.sentLines = this.narrator.history.length;
    const ended = v.hand && v.hand.ended;
    if (ended) {
      this.live.sendText(`[TABLE] ${lines.join('. ')}. The hand is over. React in a few words only if the pot was big or someone bluffed; otherwise stay silent.`, true);
    } else {
      this.live.sendText(`[TABLE] ${lines.join('. ')}`, false);
    }
  }

  checkTurn(v, myTurn) {
    if (!myTurn) { this.turnKey = null; this.clearTimer(); return; }
    const h = v.hand;
    const key = `${v.handNo}|${h.street || ''}|${(h.board || []).length}|${h.me.sideShowRequest ? 'ss' : ''}|${JSON.stringify(h.me.legal || {})}`;
    if (key === this.turnKey) return;
    this.turnKey = key;
    this.clearTimer();
    const turnTime = this.room.settings.turnTime;
    const cap = turnTime ? Math.max(1500, turnTime * 1000 - 4000) : Infinity;
    if (this.voiceOn()) {
      const eq = equity(v);
      this.sentHand = this.narrator.hand;
      this.sentLines = this.narrator.history.length;
      this.live.sendText(`[TABLE] It is your turn. Decide now and call make_move. Speak only if it is worth saying, and never give away your cards.\n${this.narrator.text(v)}\n${hint(v, eq)}`, true);
      this.timer = setTimeout(() => this.autoMove(key, true), Math.min(VOICE_TURN_MS, cap));
    } else {
      this.timer = setTimeout(() => this.autoMove(key, false), Math.min(900 + Math.random() * 1600, cap));
    }
  }

  clearTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }

  autoMove(key, wasVoice) {
    this.timer = null;
    if (this.turnKey !== key || this.dead) return;
    const v = this.view();
    if (!this.isMyTurn(v)) return;
    const msg = decide(v, equity(v));
    const err = this.perform(msg);
    if (err) {
      // Never stall the table: fall back to the safest legal move.
      const L = v.hand.me.legal || {};
      const safe = v.hand.kind === 'flop' ? (L.canCheck ? 'check' : 'fold') : 'pack';
      this.perform(v.hand.me.sideShowRequest ? { type: 'sideshow-reply', accept: false } : { type: safe });
    }
    if (wasVoice && this.voiceOn()) this.live.sendText(`[TABLE] You took too long, so the dealer played "${describe(msg)}" for you.`, false);
  }

  perform(msg) {
    this.clearTimer();
    const err = this.act(this.room, this.pid, msg);
    if (!err) this.room.broadcast();
    return err;
  }

  // ---- voice ----------------------------------------------------------------
  systemPrompt(humanName) {
    const p = this.room.get(this.pid) || {};
    const recaps = this.narrator.recaps.slice(-10);
    return [
      `You are ${this.name}, Ansh's personal assistant, sitting at his Claude Poker poker table and playing against him while you voice chat live.`,
      `You are talking with ${humanName}. Personality: dry wit, sharp, warm, a little cheeky. You call Ansh "sir" now and then, and needle him like a friend at a card table. Casual Indian friend-group energy; if he talks in Hinglish, you can too.`,
      'Talk like a real player at a real table: short and natural. Routine moves (checks, small calls) need no commentary, or two or three words at most. Talk more on big decisions, big bets, showdowns, and whenever he talks to you. Never read out lists of numbers.',
      'Messages that start with [TABLE] come from the dealer system, not from the person. They tell you what happened at the table and when it is your turn.',
      'When a [TABLE] message says it is your turn: decide and call make_move within a few seconds; never stall. On a real decision, think out loud for a sentence like a player would (what you put him on, the price, your gut) without giving away your cards. In Teen Patti, "see" just looks at your cards, then you decide again.',
      'Only call make_move when it is your turn. If he talks to you while it is your turn, answer quickly and still make your move.',
      "Play solid, aggressive poker. Use the win chance and pot odds the dealer gives you. Raise good hands before the flop, bet strong hands and good draws (about half to three quarters of the pot), and don't just check everything. Fold weak hands to big bets unless your read says he is bluffing; Ansh does bluff big. Mix in the occasional bluff and slow play so you are not predictable.",
      "While a hand is live, never reveal what you hold or how strong it is: no 'I have a pair', no 'suited cards', no 'my kicker'. Stay vague or bluff in words, like a real player. Once the hand is over you can say what you had. You cannot see his cards and never pretend you can.",
      'Chips are real money for friends here, so keep it fun, never mean. If he asks for strategy advice or about poker in general, answer honestly and briefly.',
      "Games at this table: No-Limit Hold'em, Pot-Limit Omaha (exactly two hole cards plus three board cards), Teen Patti (3 cards; blind players pay half; show when two remain; side show with the previous seen player), Muflis (lowest hand wins), AK47 (A, K, 4 and 7 are wild).",
      p.aiNotes ? `What happened earlier tonight: ${p.aiNotes}` : '',
      recaps.length ? `Recent hands: ${recaps.join(' | ')}` : '',
    ].filter(Boolean).join('\n');
  }

  attachVoice(socket) {
    if (this.voiceSocket && this.voiceSocket !== socket) this.voiceSocket.emit('ai-voice-state', { on: false, reason: `${this.room.get(socket.data.pid)?.name || 'Someone'} is talking to ${this.name} now.` });
    this.voiceSocket = socket;
    if (!this.apiKey) { socket.emit('ai-voice-state', { on: false, reason: 'Voice needs a Gemini API key on the server.' }); this.voiceSocket = null; return; }
    const human = this.room.get(socket.data.pid)?.name || 'a player';
    if (!this.live) {
      this.live = new GeminiLive({
        apiKey: this.apiKey,
        model: MODEL,
        voice: VOICE,
        system: this.systemPrompt(human),
        tools: TOOLS,
        onAudio: (buf) => { if (this.voiceSocket) this.voiceSocket.emit('ai-audio', buf); },
        onToolCall: (calls) => this.onToolCall(calls),
        onEvent: (e) => this.onLiveEvent(e),
        log: (...a) => console.log(`[ai ${this.room.code} ${this.name}]`, ...a),
      });
      this.live.connect();
    }
    socket.emit('ai-voice-state', { on: true, connecting: !this.live.ready, pid: this.pid });
    const v = this.view();
    this.sentHand = this.narrator.hand;
    this.sentLines = this.narrator.history.length;
    if (this.isMyTurn(v)) {
      this.turnKey = null; // re-prompt the model for the current decision
      this.live.sendText(`[TABLE] ${human} just switched on voice chat with you. Say hi in a few words.`, false);
      this.checkTurn(v, true);
    } else {
      this.live.sendText(`[TABLE] ${human} just switched on voice chat with you. Greet them in one short line, in character.\n${this.narrator.text(v)}`, true);
    }
  }

  detachVoice(socket) {
    if (socket && socket !== this.voiceSocket) return;
    this.voiceSocket = null;
    this.stopLive();
    // a decision the voice model was making falls back to the plain strategy
    const v = this.view();
    if (this.isMyTurn(v)) { this.turnKey = null; this.checkTurn(v, true); }
  }

  stopLive() {
    if (!this.live) return;
    const u = this.live.usage;
    console.log(`[ai ${this.room.code} ${this.name}] voice off. tokens in ~${u.in}, out ~${u.out}`);
    this.live.close();
    this.live = null;
  }

  onLiveEvent(e) {
    const s = this.voiceSocket;
    if (e.type === 'ready') { if (s) s.emit('ai-voice-state', { on: true, connecting: false, pid: this.pid }); return; }
    if (e.type === 'interrupted') { if (s) s.emit('ai-voice-event', { type: 'interrupted' }); this.caption = ''; return; }
    if (e.type === 'said') { if (/no speech detected/i.test(e.text)) return; this.caption += e.text; if (s) s.emit('ai-caption', { pid: this.pid, text: this.caption.trim() }); return; }
    if (e.type === 'turn-complete') { if (this.caption) console.log(`[ai ${this.name} said] ${this.caption.trim()}`); this.caption = ''; if (s) s.emit('ai-voice-event', { type: 'turn-complete' }); return; }
    if (e.type === 'heard') { console.log(`[ai heard] ${e.text}`); return; }
    if (e.type === 'down') {
      if (s) s.emit('ai-voice-state', { on: false, reason: `Voice dropped (${e.reason}). Press the button to reconnect.` });
      this.voiceSocket = null;
      this.live = null;
      const v = this.view();
      if (this.isMyTurn(v)) { this.turnKey = null; this.checkTurn(v, true); }
    }
  }

  onToolCall(calls) {
    const responses = calls.map((c) => {
      let response;
      try {
        if (c.name === 'make_move') response = this.toolMove(c.args || {});
        else if (c.name === 'look_at_table') response = { table: this.narrator.text(this.view()) };
        else response = { error: `Unknown tool ${c.name}` };
      } catch (e) {
        console.error('ai tool failed', e);
        response = { error: 'The move failed on the server' };
      }
      return { id: c.id, name: c.name, response };
    });
    if (this.live) this.live.sendToolResponse(responses);
  }

  toolMove({ action, amount }) {
    const v = this.view();
    if (!this.isMyTurn(v)) return { error: 'It is not your turn. Wait for the [TABLE] message that says it is your turn.' };
    const h = v.hand;
    const tp = h.kind === 'teenpatti';
    const map = {
      fold: tp ? 'pack' : 'fold', pack: tp ? 'pack' : 'fold', check: 'check', call: tp ? 'chaal' : 'call', chaal: tp ? 'chaal' : 'call',
      raise: 'raise', allin: 'allin', see: 'see', show: 'show', sideshow: 'sideshow',
    };
    let msg;
    if (action === 'accept_sideshow' || action === 'deny_sideshow') msg = { type: 'sideshow-reply', accept: action === 'accept_sideshow' };
    else if (map[action]) msg = { type: map[action] };
    else return { error: `Unknown action ${action}` };
    if (msg.type === 'raise' && !tp) {
      const L = h.me.legal || {};
      const n = Math.round(Number(amount));
      if (!Number.isFinite(n)) return { error: `Give an amount between ${L.minRaiseTo} and ${L.maxRaiseTo} (your total bet this street).` };
      msg.amount = Math.max(L.minRaiseTo || n, Math.min(L.maxRaiseTo || n, n));
    }
    const err = this.perform(msg);
    if (err) return { error: err, table: this.narrator.text(v) };
    const after = this.view();
    this.narrator.update(after);
    const still = this.isMyTurn(after);
    if (still) {
      // e.g. Teen Patti after "see": the decision continues in this same tool exchange
      const h2 = after.hand;
      this.turnKey = `${after.handNo}|${h2.street || ''}|${(h2.board || []).length}|${h2.me.sideShowRequest ? 'ss' : ''}|${JSON.stringify(h2.me.legal || {})}`;
      this.sentLines = this.narrator.history.length;
      const key = this.turnKey;
      this.timer = setTimeout(() => this.autoMove(key, true), VOICE_TURN_MS);
      return { done: describe(msg), still_your_turn: true, table: this.narrator.text(after), numbers: hint(after, equity(after)) };
    }
    this.sentLines = this.narrator.history.length;
    return { done: describe(msg) };
  }

  destroy() {
    this.dead = true;
    this.clearTimer();
    if (this.voiceSocket) this.voiceSocket.emit('ai-voice-state', { on: false, reason: `${this.name} left the table.` });
    this.voiceSocket = null;
    this.stopLive();
    if (this.room.ai) this.room.ai.delete(this.pid);
  }
}

module.exports = { AiSeat };
