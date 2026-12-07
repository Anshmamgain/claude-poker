'use strict';
const crypto = require('crypto');
const { FlopHand } = require('./games/flop');
const { TeenPattiHand } = require('./games/teenpatti');

const MAX_SEATS = 8;
const VARIANTS = {
  holdem: "No-Limit Hold'em",
  omaha: 'Pot-Limit Omaha',
  teenpatti: 'Teen Patti',
  muflis: 'Teen Patti Muflis',
  ak47: 'Teen Patti AK47',
  omaha3: '3 River Omaha',
  tppoker: 'Teen Patti Poker',
};
const FLOP_GAMES = new Set(['holdem', 'omaha', 'omaha3', 'tppoker']);

const DEFAULT_SETTINGS = {
  variant: 'holdem',
  sb: 5,
  bb: 10,
  boot: 10,
  chaalLimit: 128, // max blind stake, in boots (0 = no limit)
  potLimit: 0, // forced show when the pot reaches this many boots (0 = off)
  buyIn: 1000,
  minBuyIn: 200,
  maxBuyIn: 5000,
  turnTime: 45,
  chipValue: 1, // rupees per chip, for settling up
  autoApprove: false,
};

const id = (n = 8) => crypto.randomBytes(n).toString('base64url').slice(0, n);
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0)));

class Room {
  constructor({ code, name, timing, onChange }) {
    this.code = code;
    this.name = name || 'Poker Night';
    this.createdAt = Date.now();
    this.hostId = null;
    this.settings = { ...DEFAULT_SETTINGS };
    this.players = new Map();
    this.seats = Array(MAX_SEATS).fill(null);
    this.hand = null;
    this.handNo = 0;
    this.dealerSeat = -1;
    this.paused = true;
    this.requests = [];
    this.logLines = [];
    this.chat = [];
    this.nextHandAt = null;
    this.nextTimer = null;
    this.timing = timing || { nextHand: 5000, runout: 1300 };
    this.onChange = onChange || (() => {});
    this.broadcast = () => {};
  }

  // ---- people -------------------------------------------------------------
  addPlayer(name) {
    const p = {
      id: id(10), token: id(24), name: cleanName(name), seat: null, stack: 0,
      totalBuyIn: 0, cashOut: 0, pendingChips: 0, sitOut: false, leaveAfterHand: false,
      connected: true, kicked: false, media: { mic: false, cam: false }, joinedAt: Date.now(), ai: false, aiNotes: '',
    };
    this.players.set(p.id, p);
    if (!this.hostId) this.hostId = p.id;
    this.addLog(`${p.name} joined`);
    return p;
  }

  isHost(pid) { return pid === this.hostId; }
  get(pid) { return this.players.get(pid); }

  addLog(text) {
    this.logLines.push({ at: Date.now(), text });
    if (this.logLines.length > 200) this.logLines.shift();
  }

  addChat(pid, text, opts = {}) {
    const p = this.get(pid);
    const t = String(text || '').trim().slice(0, 300);
    if (!p || !t) return 'Message is empty';
    this.chat.push({ at: Date.now(), from: p.id, name: p.name, text: t, ...(opts.claude ? { claude: true } : {}) });
    if (this.chat.length > 150) this.chat.shift();
    return null;
  }

  inLiveHand(pid) {
    return !!(this.hand && !this.hand.ended && this.hand.hasPlayer(pid));
  }

  // ---- seats & buy-ins ----------------------------------------------------
  sit(pid, seat, amount) {
    const p = this.get(pid);
    if (!p) return 'Unknown player';
    if (p.seat !== null) return 'You already have a seat';
    seat = Number(seat);
    if (!(seat >= 0 && seat < MAX_SEATS)) return 'Pick a seat';
    if (this.seats[seat]) return 'That seat is taken';
    const err = this.validateBuyIn(amount);
    if (err) return err;
    this.seats[seat] = pid;
    p.seat = seat;
    p.sitOut = false;
    p.leaveAfterHand = false;
    this.addLog(`${p.name} sat down`);
    return this.requestBuyIn(pid, amount);
  }

  validateBuyIn(amount) {
    const a = Math.floor(Number(amount));
    const s = this.settings;
    if (!Number.isFinite(a) || a <= 0) return 'Enter a buy-in amount';
    if (a < s.minBuyIn) return `Minimum buy-in is ${s.minBuyIn}`;
    if (a > s.maxBuyIn) return `Maximum buy-in is ${s.maxBuyIn}`;
    return null;
  }

  requestBuyIn(pid, amount) {
    const p = this.get(pid);
    if (!p || p.seat === null) return 'Take a seat first';
    const err = this.validateBuyIn(amount);
    if (err) return err;
    const a = Math.floor(Number(amount));
    this.requests = this.requests.filter((r) => r.playerId !== pid);
    const req = { id: id(8), playerId: pid, amount: a, at: Date.now() };
    // A Claude seat added by the host buys in like the host's own chips.
    const hostsClaude = p.claudeSeat && this.isHost(p.ownerId);
    if (this.isHost(pid) || this.settings.autoApprove || p.ai || hostsClaude) {
      this.applyBuyIn(req, this.isHost(pid) || p.ai || hostsClaude ? 'host' : 'auto');
    } else {
      this.requests.push(req);
      this.addLog(`${p.name} asked to buy in for ${a}`);
    }
    return null;
  }

  cancelRequest(pid) {
    this.requests = this.requests.filter((r) => r.playerId !== pid);
    return null;
  }

  decideRequest(hostId, reqId, approve) {
    if (!this.isHost(hostId)) return 'Only the host can approve buy-ins';
    const req = this.requests.find((r) => r.id === reqId);
    if (!req) return 'That request is gone';
    this.requests = this.requests.filter((r) => r.id !== reqId);
    const p = this.get(req.playerId);
    if (!p || p.seat === null) return 'Player left the table';
    if (approve) this.applyBuyIn(req, 'host');
    else this.addLog(`Host declined ${p.name}'s buy-in`);
    return null;
  }

  // Chips only ever land between hands. If the player is in a live hand they wait in pendingChips.
  applyBuyIn(req, by) {
    const p = this.get(req.playerId);
    p.totalBuyIn += req.amount;
    if (this.inLiveHand(p.id)) {
      p.pendingChips += req.amount;
      this.addLog(`${p.name} bought in for ${req.amount} (chips arrive after this hand)`);
    } else {
      p.stack += req.amount;
      this.addLog(`${p.name} bought in for ${req.amount}`);
    }
    this.save();
    this.maybeStartSoon();
  }

  standUp(pid) {
    const p = this.get(pid);
    if (!p || p.seat === null) return 'You are not seated';
    this.requests = this.requests.filter((r) => r.playerId !== pid);
    if (this.inLiveHand(pid)) {
      p.leaveAfterHand = true;
      const hp = this.hand.player(pid);
      if (!hp.folded) this.forceFold(pid);
      return null;
    }
    this.doStand(p);
    return null;
  }

  forceFold(pid) {
    const h = this.hand;
    const hp = h.player(pid);
    if (!hp || hp.folded || h.ended) return;
    if (h.ps[h.toAct] === hp && !(h.sideShow)) {
      h.act(pid, { type: h.kind === 'teenpatti' ? 'pack' : 'fold' });
    } else {
      hp.folded = true;
      hp.lastAction = h.kind === 'teenpatti' ? 'Packed' : 'Fold';
      if (h.sideShow && (h.sideShow.toId === pid || h.sideShow.fromId === pid)) h.resolveSideShow(false);
      else if (h.kind === 'flop') { if (h.active().length === 1) h.winUncontested(); else if (!h.runningOut) h.continueRound(); }
      else if (h.active().length === 1) h.winUncontested();
      else if (h.canAct().length <= 1) h.showdown();
    }
  }

  doStand(p) {
    const chips = p.stack + p.pendingChips;
    p.cashOut += chips;
    p.stack = 0;
    p.pendingChips = 0;
    if (p.seat !== null) this.seats[p.seat] = null;
    p.seat = null;
    p.leaveAfterHand = false;
    p.sitOut = false;
    this.addLog(`${p.name} stood up with ${chips}`);
    this.save();
  }

  setSitOut(pid, value) {
    const p = this.get(pid);
    if (!p || p.seat === null) return 'You are not seated';
    p.sitOut = !!value;
    this.addLog(`${p.name} is ${p.sitOut ? 'sitting out' : 'back'}`);
    if (!p.sitOut) this.maybeStartSoon();
    return null;
  }

  kick(hostId, pid) {
    if (!this.isHost(hostId)) return 'Only the host can remove players';
    if (pid === hostId) return 'You cannot remove yourself';
    const p = this.get(pid);
    if (!p) return 'Unknown player';
    if (p.seat !== null) this.standUp(pid);
    p.kicked = true;
    this.addLog(`${p.name} was removed by the host`);
    return null;
  }

  // ---- AI players -----------------------------------------------------------
  addAi(hostId) {
    if (!this.isHost(hostId)) return { error: 'Only the host can add an AI player' };
    const seat = this.seats.findIndex((x) => !x);
    if (seat < 0) return { error: 'The table is full' };
    const taken = new Set([...this.players.values()].filter((p) => !p.kicked).map((p) => p.name));
    let name = 'Alfred';
    for (let i = 2; taken.has(name); i++) name = `Alfred ${i}`;
    const p = this.addPlayer(name);
    p.ai = true;
    const err = this.sit(p.id, seat, this.settings.buyIn);
    if (err) { p.kicked = true; return { error: err }; }
    return { pid: p.id };
  }

  // A player's own Claude takes a seat as their opponent. Nobody on the server moves for it: it plays
  // through the Claude Poker connector in its owner's Claude app, and the table waits for it.
  addClaude(ownerId) {
    const owner = this.get(ownerId);
    if (!owner || owner.kicked) return { error: 'Join the table first' };
    const mine = [...this.players.values()].find((p) => p.claudeSeat && p.ownerId === ownerId && !p.kicked);
    if (mine) return { pid: mine.id, existing: true };
    const seat = [4, 3, 5, 2, 6, 1, 7, 0].find((s) => !this.seats[s]); // across the table first
    if (seat === undefined) return { error: 'The table is full' };
    const taken = new Set([...this.players.values()].filter((p) => !p.kicked).map((p) => p.name));
    let name = `${owner.name.slice(0, 12)}'s Claude`;
    for (let i = 2; taken.has(name); i++) name = `${owner.name.slice(0, 10)}'s Claude ${i}`;
    const p = this.addPlayer(name);
    p.claudeSeat = true;
    p.ownerId = ownerId;
    p.connected = true;
    if (this.settings.turnTime) {
      this.settings = { ...this.settings, turnTime: 0 };
      this.addLog('Move timer is off while a Claude plays, so it has time to talk');
    }
    const err = this.sit(p.id, seat, this.settings.buyIn);
    if (err) { p.kicked = true; return { error: err }; }
    return { pid: p.id };
  }

  becomeAi(pid, notes) {
    const p = this.get(pid);
    if (!p) return 'Unknown player';
    p.ai = true;
    p.connected = true;
    if (notes !== undefined) p.aiNotes = String(notes || '').slice(0, 6000);
    this.addLog(`${p.name} is now played by the AI`);
    this.save();
    return null;
  }

  makeHost(hostId, pid) {
    if (!this.isHost(hostId)) return 'Only the host can hand over hosting';
    const p = this.get(pid);
    if (!p || p.kicked) return 'Unknown player';
    this.hostId = pid;
    this.addLog(`${p.name} is now the host`);
    return null;
  }

  updateSettings(hostId, patch) {
    if (!this.isHost(hostId)) return 'Only the host can change the game';
    const s = { ...this.settings };
    if (patch.variant !== undefined) {
      if (!VARIANTS[patch.variant]) return 'Unknown game';
      s.variant = patch.variant;
    }
    const ints = {
      sb: [1, 1e7], bb: [1, 1e7], boot: [1, 1e7], chaalLimit: [0, 1e6], potLimit: [0, 1e7],
      buyIn: [1, 1e9], minBuyIn: [1, 1e9], maxBuyIn: [1, 1e9], turnTime: [0, 600],
    };
    for (const [k, [lo, hi]] of Object.entries(ints)) if (patch[k] !== undefined) s[k] = clampInt(patch[k], lo, hi);
    if (patch.chipValue !== undefined) {
      const v = Number(patch.chipValue);
      if (!(v >= 0 && v <= 1e6)) return 'Chip value must be a number';
      s.chipValue = v;
    }
    if (patch.autoApprove !== undefined) s.autoApprove = !!patch.autoApprove;
    if (patch.name !== undefined) this.name = String(patch.name).trim().slice(0, 40) || this.name;
    if (s.bb < s.sb) return 'Big blind must be at least the small blind';
    if (s.minBuyIn > s.maxBuyIn) return 'Minimum buy-in is above the maximum';
    s.buyIn = Math.max(s.minBuyIn, Math.min(s.maxBuyIn, s.buyIn));
    const changedGame = s.variant !== this.settings.variant;
    this.settings = s;
    this.addLog(changedGame ? `Next hand: ${VARIANTS[s.variant]}` : 'Host updated the table settings');
    this.save();
    return null;
  }

  // ---- game flow ----------------------------------------------------------
  setPaused(hostId, paused) {
    if (!this.isHost(hostId)) return 'Only the host can start or pause';
    this.paused = !!paused;
    this.addLog(this.paused ? 'Host paused the game after this hand' : 'Host started the game');
    if (!this.paused) this.maybeStartHand();
    return null;
  }

  eligible() {
    return this.seats
      .map((pid) => pid && this.get(pid))
      .filter((p) => p && p.stack > 0 && !p.sitOut && !p.leaveAfterHand && !p.kicked);
  }

  maybeStartSoon() {
    if (this.paused || this.hand || this.nextTimer || this.nextHandAt) return;
    if (this.eligible().length < 2) return;
    this.scheduleNext(this.timing.nextHand ? 1500 : 0);
  }

  scheduleNext(ms) {
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = null;
    if (!ms) { this.hand = null; this.maybeStartHand(); return; }
    this.nextHandAt = Date.now() + ms;
    if (this.lazy) return;
    this.nextTimer = setTimeout(() => {
      this.nextTimer = null;
      this.nextHandAt = null;
      if (this.hand && this.hand.ended) { this.hand.destroy(); this.hand = null; }
      this.maybeStartHand();
      this.broadcast();
    }, ms);
  }

  maybeStartHand() {
    if (this.paused) return false;
    if (this.hand && !this.hand.ended) return false;
    if (this.hand) { this.hand.destroy(); this.hand = null; }
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = null;
    this.nextHandAt = null;
    const players = this.eligible();
    if (players.length < 2) return false;
    if (this.settings.variant === 'omaha3' && players.length > 7) {
      if (!this.capWarned) { this.addLog('3 River Omaha deals 6 cards each, so it fits 7 players at most. One player should sit out.'); this.capWarned = true; }
      return false;
    }
    this.capWarned = false;
    // move the button to the next eligible seat
    const seats = players.map((p) => p.seat).sort((a, b) => a - b);
    this.dealerSeat = seats.find((s) => s > this.dealerSeat) ?? seats[0];
    const s = this.settings;
    const opts = {
      players: players.sort((a, b) => a.seat - b.seat).map((p) => ({ id: p.id, name: p.name, seat: p.seat, stack: p.stack })),
      dealerSeat: this.dealerSeat,
      variant: s.variant,
      sb: s.sb, bb: s.bb, boot: s.boot, chaalLimit: s.chaalLimit, potLimit: s.potLimit,
    };
    this.handNo += 1;
    this.hand = FLOP_GAMES.has(s.variant) ? new FlopHand(this, opts) : new TeenPattiHand(this, opts);
    this.hand.handNo = this.handNo;
    this.addLog(`Hand ${this.handNo}: ${VARIANTS[s.variant]}`);
    this.hand.start();
    return true;
  }

  // Called by the engine once a hand is settled.
  onHandEnd(hand) {
    for (const hp of hand.ps) {
      const p = this.get(hp.id);
      if (!p) continue;
      p.stack = hp.stack;
      if (p.pendingChips) { p.stack += p.pendingChips; p.pendingChips = 0; }
      if (hand.timedOut.has(p.id)) p.sitOut = true;
    }
    for (const hp of hand.ps) {
      const p = this.get(hp.id);
      if (p && p.leaveAfterHand) this.doStand(p);
    }
    this.save();
    this.scheduleNext(this.timing.nextHand);
  }

  // ---- ledger -------------------------------------------------------------
  ledger() {
    const rows = [...this.players.values()]
      .filter((p) => p.totalBuyIn > 0 || p.cashOut > 0)
      .map((p) => {
        const onTable = p.stack + p.pendingChips;
        return { id: p.id, name: p.name, buyIn: p.totalBuyIn, cashOut: p.cashOut, onTable, net: p.cashOut + onTable - p.totalBuyIn, seated: p.seat !== null };
      })
      .sort((a, b) => b.net - a.net);
    return { rows, transfers: settle(rows) };
  }

  // ---- views --------------------------------------------------------------
  viewFor(pid) {
    const me = this.get(pid);
    const hv = this.hand ? this.hand.view(pid) : null;
    const handStacks = new Map();
    if (hv && !this.hand.ended) for (const hp of hv.players) handStacks.set(hp.id, hp.stack);
    const players = [...this.players.values()].filter((p) => !p.kicked).map((p) => ({
      id: p.id, name: p.name, seat: p.seat,
      stack: handStacks.has(p.id) ? handStacks.get(p.id) : p.stack,
      pendingChips: p.pendingChips, connected: p.connected, sitOut: p.sitOut, leaving: p.leaveAfterHand,
      isHost: p.id === this.hostId, media: p.media, ai: !!p.ai,
      claudeSeat: !!p.claudeSeat, ownerId: p.ownerId || null,
      claude: !!p.claudeAt && Date.now() - p.claudeAt < 3 * 60 * 1000, // this Claude seat called its tools in the last 3 minutes
      requested: this.requests.some((r) => r.playerId === p.id),
    }));
    return {
      now: Date.now(),
      code: this.code,
      name: this.name,
      me: pid,
      hostId: this.hostId,
      isHost: pid === this.hostId,
      settings: this.settings,
      variants: VARIANTS,
      paused: this.paused,
      handNo: this.handNo,
      seats: this.seats,
      players,
      requests: (me && pid === this.hostId ? this.requests : this.requests.filter((r) => r.playerId === pid))
        .map((r) => ({ ...r, name: this.get(r.playerId)?.name })),
      ledger: this.ledger(),
      hand: hv,
      nextHandAt: this.nextHandAt,
      log: this.logLines.slice(-60),
      chat: this.chat.slice(-80),
    };
  }

  // ---- serverless clock ---------------------------------------------------
  // With no long-running process, every request first catches the table up to `now`.
  advance(now = Date.now()) {
    let ran = false;
    for (let guard = 0; guard < 200; guard++) {
      if (this.hand && this.hand.runDue(now)) { ran = true; continue; }
      if (this.nextHandAt && this.nextHandAt <= now) {
        this.nextHandAt = null;
        if (this.hand && this.hand.ended) { this.hand.destroy(); this.hand = null; }
        this.maybeStartHand();
        ran = true;
        continue;
      }
      break;
    }
    return ran;
  }

  dueAt() {
    const t = [];
    if (this.hand) { const h = this.hand.dueAt(); if (h) t.push(h); }
    if (this.nextHandAt) t.push(this.nextHandAt);
    return t.length ? Math.min(...t) : null;
  }

  // ---- persistence --------------------------------------------------------
  save() { this.onChange(this); }

  toJSON() {
    // Stacks from before the live hand, so a restart refunds the hand in progress.
    const live = this.hand && !this.hand.ended;
    return {
      code: this.code, name: this.name, createdAt: this.createdAt, lastActive: this.lastActive || this.createdAt, hostId: this.hostId,
      settings: this.settings, seats: this.seats, handNo: this.handNo, dealerSeat: this.dealerSeat,
      players: [...this.players.values()].map((p) => {
        const hp = live ? this.hand.player(p.id) : null;
        return {
          id: p.id, token: p.token, name: p.name, seat: p.seat,
          stack: hp ? hp.startStack : p.stack,
          totalBuyIn: p.totalBuyIn, cashOut: p.cashOut, pendingChips: p.pendingChips,
          sitOut: p.sitOut, kicked: p.kicked, joinedAt: p.joinedAt, ai: !!p.ai, aiNotes: p.aiNotes || '',
        };
      }),
      requests: this.requests,
      log: this.logLines.slice(-60),
      chat: this.chat.slice(-80),
    };
  }

  static fromJSON(data, opts) {
    const r = new Room({ code: data.code, name: data.name, ...opts });
    Object.assign(r, {
      createdAt: data.createdAt, lastActive: data.lastActive || data.createdAt, hostId: data.hostId, settings: { ...DEFAULT_SETTINGS, ...data.settings },
      seats: data.seats, handNo: data.handNo, dealerSeat: data.dealerSeat, requests: data.requests || [],
      logLines: data.log || [], chat: data.chat || [], paused: true,
    });
    for (const p of data.players) {
      r.players.set(p.id, { ...p, connected: !!p.ai, leaveAfterHand: false, media: { mic: false, cam: false } });
    }
    r.addLog('Server restarted. Hand in progress was refunded. Host, press Start to continue.');
    return r;
  }
}

function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
  return n || 'Player';
}

// Fewest transfers: biggest loser pays biggest winner until everyone is square.
function settle(rows) {
  const debtors = rows.filter((r) => r.net < 0).map((r) => ({ name: r.name, id: r.id, amt: -r.net })).sort((a, b) => b.amt - a.amt);
  const creditors = rows.filter((r) => r.net > 0).map((r) => ({ name: r.name, id: r.id, amt: r.net })).sort((a, b) => b.amt - a.amt);
  const out = [];
  let i = 0; let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amt = Math.min(debtors[i].amt, creditors[j].amt);
    if (amt > 0) out.push({ from: debtors[i].name, fromId: debtors[i].id, to: creditors[j].name, toId: creditors[j].id, amount: amt });
    debtors[i].amt -= amt; creditors[j].amt -= amt;
    if (debtors[i].amt === 0) i++;
    if (creditors[j].amt === 0) j++;
  }
  return out;
}

module.exports = { Room, VARIANTS, DEFAULT_SETTINGS, MAX_SEATS, settle };
