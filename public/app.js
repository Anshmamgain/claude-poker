/* Claude Poker client: lobby, table rendering, actions, ledger, and bringing your own Claude. */
(() => {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
  const rupees = (chips, v) => {
    const cv = v && v.settings.chipValue;
    if (!cv) return '';
    const amt = chips * cv;
    return `₹${amt.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  };
  const mq = window.matchMedia('(max-width: 860px)');
  // Product events for Microsoft Clarity (loaded only on the hosted build). Names only, never player data.
  const track = (name) => { try { if (typeof window.clarity === 'function') window.clarity('event', name); } catch (e) { /* analytics is optional */ } };

  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const SUIT_NAME = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
  const RANK_NAME = { A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack', T: '10' };
  const AK47 = new Set(['A', 'K', '4', '7']);
  const COLORS = ['#7a3b5e', '#2f5d7a', '#5a6f2c', '#8a5a2b', '#4b3b7a', '#8a3b36', '#2f6b5f', '#6b4f7a'];

  const ICON = {
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
    micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 10V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.6 2.5M5 11a7 7 0 0 0 11.2 5.6M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18"/></svg>',
    cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/></svg>',
    camOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 16v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1M10 6h4a2 2 0 0 1 2 2v3l5-3v9M3 3l18 18"/></svg>',
  };

  const FLOPV = new Set(['holdem', 'omaha', 'omaha3', 'tppoker']);
  // Which ranks are jokers in this hand: AK47's four, or Teen Patti Poker's turn card and its neighbours.
  function wildSet(h) {
    if (!h) return null;
    if (h.variant === 'ak47') return AK47;
    if (h.variant === 'tppoker' && h.jokerRanks) return new Set(h.jokerRanks.map((n) => '23456789TJQKA'[n - 2]));
    return null;
  }
  function cardHTML(c, o = {}) {
    if (!c) return '<div class="card back" aria-label="Face-down card"></div>';
    const r = c[0]; const s = c[1];
    const cls = ['card', (s === 'h' || s === 'd') && 'red', o.wild && o.wild.has(r) && 'wild', o.best && 'best', o.dim && 'dim'].filter(Boolean).join(' ');
    const rank = r === 'T' ? '10' : r;
    return `<div class="${cls}" aria-label="${RANK_NAME[r] || r} of ${SUIT_NAME[s]}"><b class="${rank === '10' ? 'ten' : ''}">${rank}</b><i>${SUIT[s]}</i></div>`;
  }

  function initials(name) {
    const parts = String(name).trim().split(/\s+/);
    return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
  }
  function colorFor(id) {
    let h = 0;
    for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return COLORS[h % COLORS.length];
  }
  // Cards that just landed get a deal animation; cards already on screen stay still when their row redraws.
  function setHTML(el, html) {
    if (el._html === html) return;
    el.innerHTML = html;
    el._html = html;
    const before = el._cards || new Map();
    const now = new Map();
    let fresh = 0;
    for (const c of el.querySelectorAll('.card[aria-label]')) {
      const k = c.getAttribute('aria-label');
      const n = (now.get(k) || 0) + 1;
      now.set(k, n);
      if (n > (before.get(k) || 0)) { c.classList.add('deal'); c.style.animationDelay = `${fresh++ * 70}ms`; }
    }
    el._cards = now;
  }

  function toast(msg, kind = 'info', ms = 3800) {
    const t = document.createElement('div');
    t.className = `toast ${kind}`;
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  let actx = null;
  function beep(notes) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      let t = actx.currentTime;
      for (const [f, d] of notes) {
        const o = actx.createOscillator(); const g = actx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.18, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g).connect(actx.destination);
        o.start(t); o.stop(t + d + 0.02);
        t += d * 0.8;
      }
    } catch (e) { /* no audio */ }
  }

  // ---------- identity (per table, per profile so you can test with ?profile=x) ----------
  const PROFILE = new URLSearchParams(location.search).get('profile') || 'main';
  // ?nomedia joins without camera or mic: watching from another device, or taking screenshots.
  const NOMEDIA = new URLSearchParams(location.search).has('nomedia');
  const K = (k) => `cpoker:${PROFILE}:${k}`;
  const loadCreds = (c) => { try { return JSON.parse(localStorage.getItem(K(`t:${c}`))); } catch (e) { return null; } };
  const saveCreds = (c, r) => localStorage.setItem(K(`t:${c}`), JSON.stringify({ playerId: r.playerId, token: r.token }));
  const clearCreds = (c) => localStorage.removeItem(K(`t:${c}`));

  // ---------- state ----------
  const CFG = window.POKER_CONFIG || { base: '', socket: '' };
  const BASE = CFG.base || '';
  // Serverless hosting (Vercel) talks plain HTTP through net.js; a long-running server uses Socket.IO.
  const HTTP = CFG.mode === 'http';
  const ioOpts = { path: `${BASE}/socket.io`, transports: ['websocket', 'polling'] };
  const socket = HTTP ? window.HomaNet.connect(BASE) : CFG.socket ? io(CFG.socket, ioOpts) : io(ioOpts);
  let V = null;
  let code = null;
  let joined = false;
  let skew = 0;
  let mediaStarted = false;
  let panelTab = 'chat';
  let dockSig = '';
  let wasMyTurn = false;
  let seenReqs = new Set();
  let unread = 0;
  let lastChatCount = 0;
  let busy = false;
  const seatEls = [];
  const videoEls = new Map();

  function showScreen(id) { for (const s of ['landing', 'joinScreen', 'tableScreen']) $(`#${s}`).hidden = s !== id; }
  function codeFromPath() {
    const rest = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname;
    const m = rest.match(/^\/t\/([A-Za-z0-9]{5})\/?$/);
    return m ? m[1].toUpperCase() : null;
  }

  function send(type, data = {}) {
    return new Promise((res) => {
      socket.emit('act', { type, ...data }, (r) => {
        if (r && r.error) toast(r.error, 'error');
        res(r || {});
      });
    });
  }

  // ---------- lobby ----------
  function boot() {
    const nm = localStorage.getItem(K('name')) || '';
    for (const i of $$('input[name="name"]')) i.value = nm;
    code = codeFromPath();
    if (!code) { showScreen('landing'); return; }
    // A "#me=<player>.<token>" link moves your seat to this browser.
    const moved = location.hash.match(/^#me=([\w-]+)\.([\w-]+)$/);
    if (moved) { saveCreds(code, { playerId: moved[1], token: moved[2] }); history.replaceState(null, '', location.pathname + location.search); }
    const creds = loadCreds(code);
    if (creds) join({ playerId: creds.playerId, token: creds.token }, true);
    else showJoinScreen();
  }

  function showJoinScreen(err) {
    showScreen('joinScreen');
    const e = $('#joinError');
    e.hidden = !err; e.textContent = err || '';
    socket.emit('peek', { code }, (r) => {
      if (r && r.error) { e.textContent = r.error; e.hidden = false; $('#linkJoinForm button').disabled = true; return; }
      if (r) $('#joinTitle').textContent = `Join ${r.name}`;
    });
  }

  function join(extra, silent) {
    socket.emit('join', { code, ...extra }, (r) => {
      if (!r) return;
      if (r.error) {
        clearCreds(code);
        if (silent) showJoinScreen(r.error); else { const e = $('#joinError'); e.textContent = r.error; e.hidden = false; }
        return;
      }
      if (r.needName) { clearCreds(code); showJoinScreen(); return; }
      saveCreds(r.code, r);
      code = r.code;
      RTC.selfId = r.playerId;
      joined = true;
      enterTable();
    });
  }

  $('#createForm').addEventListener('submit', (e) => {
    e.preventDefault();
    track('deal_me_in');
    const f = new FormData(e.target);
    const name = String(f.get('name')).trim();
    localStorage.setItem(K('name'), name);
    e.target.querySelector('button').disabled = true;
    socket.emit('create', { name, table: f.get('table') }, (r) => {
      e.target.querySelector('button').disabled = false;
      if (!r || r.error) { toast((r && r.error) || 'Could not start a table', 'error'); return; }
      saveCreds(r.code, r);
      code = r.code;
      RTC.selfId = r.playerId;
      joined = true;
      history.pushState({ code }, '', `${BASE}/t/${code}${location.search}`);
      enterTable().then(() => { if (HTTP) startVersusClaude(); });
    });
  });

  $('#joinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    code = String(f.get('code')).trim().toUpperCase();
    const name = String(f.get('name')).trim();
    localStorage.setItem(K('name'), name);
    socket.emit('join', { code, name }, (r) => {
      if (!r || r.error) { toast((r && r.error) || 'Could not join', 'error'); return; }
      saveCreds(r.code, r);
      code = r.code;
      RTC.selfId = r.playerId;
      joined = true;
      history.pushState({ code }, '', `${BASE}/t/${code}${location.search}`);
      enterTable();
    });
  });

  $('#linkJoinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = String(new FormData(e.target).get('name')).trim();
    localStorage.setItem(K('name'), name);
    join({ name });
  });

  window.addEventListener('popstate', () => location.reload());

  // ---------- connection ----------
  socket.on('connect', () => {
    if (!joined || !code) return;
    const c = loadCreds(code);
    if (!c) return;
    socket.emit('join', { code, playerId: c.playerId, token: c.token }, (r) => {
      if (r && r.ok && mediaStarted) { RTC.dropAll(); sendMedia(); RTC.ready(); }
    });
  });
  socket.on('disconnect', () => { if (joined) toast('Connection lost. Reconnecting…', 'error', 2500); });
  socket.on('state', (v) => {
    const was = V;
    skew = v.now - Date.now();
    V = v;
    if (v.hand && !v.hand.ended && (!was || was.handNo !== v.handNo)) track('hand_started');
    if (v.hand && v.hand.ended && was && was.handNo === v.handNo && was.hand && !was.hand.ended) track('hand_finished');
    render();
  });
  socket.on('kicked', () => { joined = false; clearCreds(code); RTC.dropAll(); blockingMessage('The host removed you from this table.'); });
  socket.on('replaced', () => { joined = false; RTC.dropAll(); blockingMessage('This table is now open in another tab or on another device.'); });
  socket.on('gone', () => { joined = false; RTC.dropAll(); blockingMessage('This table has closed. Start a new one from the front page.'); });

  function blockingMessage(text) {
    openModal(`<h2>You left the table</h2><p>${esc(text)}</p><div class="row"><a class="btn primary" href="${BASE}/">Go to start</a></div>`, null, { locked: true });
  }

  async function enterTable() {
    showScreen('tableScreen');
    buildSeats();
    render();
    if (HTTP && loadClaudeKey() && myClaude()) pointClaude();
    if (!mediaStarted && !NOMEDIA) {
      mediaStarted = true;
      await RTC.init(socket);
      const r = await RTC.startMedia();
      if (r.error) toast(r.error, 'error', 6000); else if (r.warning) toast(r.warning, 'info', 5000);
      sendMedia();
      RTC.ready();
    }
  }

  function sendMedia() { socket.emit('act', { type: 'media', mic: RTC.micOn, cam: RTC.camOn }); }

  RTC.onChange = () => {
    renderMediaButtons();
    $('#soundBanner').hidden = !RTC.needsGesture;
    if (V) { renderSeats(V); renderWatchers(V); }
  };
  RTC.onSpeaking = () => {
    for (const { el } of seatEls) el.classList.toggle('speaking', !!el._pid && (RTC.speaking.has(el._pid) || (AIV.speaking && el._pid === AIV.pid)));
    for (const w of $$('.watcher')) w.classList.toggle('speaking', RTC.speaking.has(w.dataset.pid));
  };
  $('#soundBtn').addEventListener('click', () => RTC.unlockAudio());
  document.addEventListener('click', () => { if (RTC.needsGesture) RTC.unlockAudio(); if (actx && actx.state === 'suspended') actx.resume(); }, { capture: true });

  // ---------- voice chat with an AI player ----------
  AIV.init(socket);
  AIV.onError = (m) => toast(m, 'error', 5000);
  AIV.onChange = () => { if (V) renderAi(V); RTC.onSpeaking(); };
  function aiPlayer(v) { return v.players.find((p) => p.ai && p.seat !== null) || v.players.find((p) => p.ai); }
  function renderAi(v) {
    const ai = aiPlayer(v);
    const btn = $('#aiBtn');
    const me = myPlayer(v);
    btn.hidden = !ai || !me || HTTP;
    if (!ai) { if (AIV.on) AIV.stop(); $('#aiCaption').hidden = true; return; }
    const label = AIV.on ? (AIV.connecting ? `Connecting to ${ai.name}...` : `Stop talking to ${ai.name}`) : `Talk to ${ai.name}`;
    setHTML(btn, `${AIV.on ? ICON.mic : ICON.micOff}<span>${esc(label)}</span>`);
    btn.classList.toggle('live', AIV.on && !AIV.connecting);
    btn.setAttribute('aria-pressed', String(AIV.on));
    const cap = $('#aiCaption');
    cap.hidden = !(AIV.on && AIV.caption);
    if (!cap.hidden) cap.textContent = `${ai.name}: ${AIV.caption}`;
  }
  $('#aiBtn').addEventListener('click', async () => {
    if (!V) return;
    const ai = aiPlayer(V);
    if (!ai) return;
    if (AIV.on) { AIV.stop(); return; }
    const err = await AIV.start(ai.id);
    if (err) toast(err, 'error', 5000);
  });

  $('#micBtn').addEventListener('click', async () => { const err = await RTC.toggleMic(); if (err) toast(err, 'error'); sendMedia(); });
  $('#camBtn').addEventListener('click', async () => { const err = await RTC.toggleCam(); if (err) toast(err, 'error'); sendMedia(); });

  function renderMediaButtons() {
    const mic = $('#micBtn'); const cam = $('#camBtn');
    mic.innerHTML = RTC.micOn ? ICON.mic : ICON.micOff;
    mic.classList.toggle('off', !RTC.micOn);
    mic.setAttribute('aria-pressed', String(RTC.micOn));
    mic.setAttribute('aria-label', RTC.micOn ? 'Mute microphone' : 'Unmute microphone');
    mic.title = mic.getAttribute('aria-label');
    cam.innerHTML = RTC.camOn ? ICON.cam : ICON.camOff;
    cam.classList.toggle('off', !RTC.camOn);
    cam.setAttribute('aria-pressed', String(RTC.camOn));
    cam.setAttribute('aria-label', RTC.camOn ? 'Turn camera off' : 'Turn camera on');
    cam.title = cam.getAttribute('aria-label');
  }

  // ---------- table geometry ----------
  const POS_WIDE = [[50, 95], [19, 89], [4.5, 50], [19, 11], [50, 5], [81, 11], [95.5, 50], [81, 89]];
  const POS_TALL = [[50, 94], [13, 77], [11, 50], [13, 23], [50, 6], [87, 23], [89, 50], [87, 77]];
  function betPos(pos) {
    const P = (mq.matches ? POS_TALL : POS_WIDE)[pos];
    const k = mq.matches ? 0.36 : 0.4;
    return [P[0] + (50 - P[0]) * k, P[1] + (50 - P[1]) * (k + 0.06)];
  }
  mq.addEventListener('change', () => { if (V) render(); });

  function buildSeats() {
    if (seatEls.length) return;
    const wrap = $('#tableWrap');
    for (let s = 0; s < 8; s++) {
      const el = document.createElement('div');
      el.className = 'seat empty';
      el.dataset.pos = s;
      el.innerHTML = `<div class="status" hidden></div><div class="seat-cards"><div class="cards-row"></div><div class="hand-label" hidden></div></div>
        <div class="tile"><div class="media"></div><div class="mic-off" hidden title="Muted">${ICON.micOff}</div><div class="timer" hidden><i></i></div></div>
        <div class="nameplate"><span class="nm"></span><span class="stk"></span></div><div class="dealer" hidden title="Dealer">D</div>`;
      wrap.appendChild(el);
      const bet = document.createElement('div');
      bet.className = 'bet';
      bet.hidden = true;
      wrap.appendChild(bet);
      seatEls.push({ el, bet, s });
    }
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sit]');
      if (b) openSit(Number(b.dataset.sit));
    });
  }

  function setMedia(slot, p, v) {
    const isMe = p.id === v.me;
    const stream = isMe ? RTC.local : RTC.remote.get(p.id);
    const camOn = isMe ? RTC.camOn : !!(p.media && p.media.cam);
    const hasVideo = camOn && stream && stream.getVideoTracks().length > 0;
    if (hasVideo) {
      let vid = videoEls.get(p.id);
      if (!vid) {
        vid = document.createElement('video');
        vid.autoplay = true; vid.playsInline = true; vid.muted = true;
        videoEls.set(p.id, vid);
      }
      if (vid.srcObject !== stream) vid.srcObject = stream;
      if (slot.firstChild !== vid || slot.childNodes.length !== 1) { slot.replaceChildren(vid); slot._html = null; }
      if (vid.paused) vid.play().catch(() => {});
    } else {
      setHTML(slot, `<div class="avatar" style="background:${colorFor(p.id)}">${esc(initials(p.name))}</div>`);
    }
  }

  // ---------- render ----------
  function render() {
    const v = V;
    if (!v) return;
    renderTop(v);
    renderSeats(v);
    renderCenter(v);
    renderDock(v);
    renderRequests(v);
    renderPanel(v);
    renderWatchers(v);
    renderMediaButtons();
    renderAi(v);
    if (openModalKind === 'settings' && !v.isHost) closeModal();
  }

  function gameLabel(v) {
    const s = v.settings;
    const name = v.variants[s.variant];
    if (FLOPV.has(s.variant)) return `${name} ${fmt(s.sb)}/${fmt(s.bb)}`;
    return `${name}, boot ${fmt(s.boot)}`;
  }

  function renderTop(v) {
    $('#tableName').textContent = v.name;
    document.title = 'Claude Poker table';
    $('#gamePill').textContent = gameLabel(v);
    $('#gamePill').classList.add('clickable');
    $('#feltGame').textContent = gameLabel(v);
    const sb = $('#startBtn');
    sb.hidden = !v.isHost;
    setHTML(sb, v.paused ? '<span class="long">Start game</span><span class="short">Start</span>' : '<span class="long">Pause game</span><span class="short">Pause</span>');
    sb.classList.toggle('primary', v.paused);
    $('#settingsBtn').hidden = !v.isHost;
  }

  function myPlayer(v) { return v.players.find((p) => p.id === v.me); }
  function nameOf(v, id) { const p = v.players.find((x) => x.id === id); return p ? p.name : 'Someone'; }

  function renderSeats(v) {
    const byId = new Map(v.players.map((p) => [p.id, p]));
    const me = byId.get(v.me);
    const mySeat = me && me.seat !== null ? me.seat : null;
    const offset = mySeat ?? 0;
    const h = v.hand;
    const hpBySeat = new Map((h ? h.players : []).map((p) => [p.seat, p]));
    const result = h && h.ended ? h.result : null;
    const winAmt = new Map(result ? result.winners.map((w) => [w.id, w.amount]) : []);
    const best = new Map(result ? result.winners.filter((w) => w.best).map((w) => [w.id, new Set(w.best)]) : []);
    const turnId = h && !h.ended ? (h.sideShow ? h.sideShow.toId : h.toActId) : null;
    const tall = mq.matches;

    for (const { el, bet, s } of seatEls) {
      const pos = (s - offset + 8) % 8;
      el.dataset.pos = pos;
      const pid = v.seats[s];
      const p = pid ? byId.get(pid) : null;
      const hp = hpBySeat.get(s);
      const media = $('.media', el);
      const status = $('.status', el);
      const wrapCards = $('.seat-cards', el);
      const cards = $('.cards-row', el);
      const label = $('.hand-label', el);
      el._pid = p ? p.id : null;
      el.classList.toggle('empty', !p);
      el.classList.toggle('me', !!p && p.id === v.me);

      if (!p) {
        setHTML(media, mySeat === null ? `<button class="sit-btn" data-sit="${s}" type="button">Sit here</button>` : '<span class="open">Open seat</span>');
        status.hidden = true; label.hidden = true; bet.hidden = true;
        setHTML(cards, '');
        $('.dealer', el).hidden = true; $('.timer', el).hidden = true; $('.mic-off', el).hidden = true;
        el.classList.remove('turn', 'folded', 'winner', 'away', 'speaking', 'has-status');
        continue;
      }

      setMedia(media, p, v);
      $('.nm', el).textContent = p.name;
      el.classList.toggle('claude-seat', !!p.claudeSeat);
      el.classList.toggle('claude', !!(p.claudeSeat && p.claude));
      $('.nameplate', el).title = p.claudeSeat ? (p.claude ? 'Claude is connected and playing' : 'Waiting for this Claude to connect') : '';
      $('.stk', el).textContent = fmt(p.stack);

      let st = ''; let cls = '';
      if (hp) {
        st = hp.lastAction || '';
        if (h.kind === 'teenpatti' && !hp.folded && !h.ended && (!st || /^Boot/.test(st))) st = hp.seen ? 'Seen' : 'Blind';
        if (/All-in|Raise|Show|Bet|Side show/.test(st)) cls = 'hot';
        if (hp.folded) cls = 'quiet';
      } else if (!p.connected) { st = 'Away'; cls = 'quiet'; } else if (p.sitOut) { st = 'Sitting out'; cls = 'quiet'; } else if (p.requested) { st = 'Buying in'; cls = 'quiet'; } else if (p.stack === 0) { st = 'No chips'; cls = 'quiet'; } else if (h && !h.ended) { st = 'Next hand'; cls = 'quiet'; }
      if (p.leaving) { st = 'Leaving'; cls = 'quiet'; }
      if (winAmt.has(p.id)) { st = `Won ${fmt(winAmt.get(p.id))}`; cls = 'hot'; }
      status.textContent = st;
      status.className = `status ${cls}`;
      status.hidden = !st;
      el.classList.toggle('has-status', !!st);

      el.classList.toggle('turn', turnId === p.id);
      el.classList.toggle('folded', !!hp && hp.folded);
      el.classList.toggle('winner', winAmt.has(p.id));
      el.classList.toggle('away', !p.connected);
      el.classList.toggle('speaking', RTC.speaking.has(p.id));
      $('.timer', el).hidden = !(turnId === p.id && h.deadline);
      const micOn = p.id === v.me ? RTC.micOn : !!(p.media && p.media.mic);
      $('.mic-off', el).hidden = !p.connected || micOn;
      $('.dealer', el).hidden = !(h && h.dealerSeat === s);

      if (hp && p.id !== v.me && (!hp.folded || hp.revealed)) {
        const faceUp = hp.cards.some(Boolean);
        wrapCards.className = `seat-cards${faceUp ? ' showdown' : ''}`;
        const b = best.get(p.id);
        cards.classList.toggle('many', hp.cards.length >= 5 && h.variant !== 'omaha3');
        cards.classList.toggle('pairs', h.variant === 'omaha3');
        setHTML(cards, hp.cards.map((c) => cardHTML(c, { wild: wildSet(h), best: b && b.has(c), dim: faceUp && result && h.kind === 'flop' && b && !b.has(c) })).join(''));
      } else setHTML(cards, '');

      const hn = (result && result.hands && result.hands[p.id]) || (hp && hp.handName);
      label.textContent = hn || '';
      label.hidden = !hn || p.id === v.me;

      if (hp && hp.bet > 0) {
        const [x, y] = betPos(pos);
        bet.style.left = `${x}%`; bet.style.top = `${y}%`;
        setHTML(bet, `<span class="chip"></span>${fmt(hp.bet)}`);
        bet.hidden = false;
      } else bet.hidden = true;
    }
    void tall;
  }

  function renderCenter(v) {
    const h = v.hand;
    const pot = $('#pot'); const board = $('#board'); const msg = $('#centerMsg');
    if (!h) {
      setHTML(pot, '');
      setHTML(board, '');
      const seatedWithChips = v.players.filter((p) => p.seat !== null && p.stack > 0 && !p.sitOut).length;
      let m;
      if (v.paused) m = v.isHost ? (seatedWithChips >= 2 ? 'Everyone ready? Press Start game.' : 'Take a seat and buy in. Start the game once two players have chips.') : 'Waiting for the host to start the game.';
      else m = seatedWithChips >= 2 ? 'Shuffling…' : 'Waiting for at least two players with chips.';
      setHTML(msg, esc(m));
      return;
    }
    if (h.kind === 'flop') {
      setHTML(pot, `Pot ${fmt(h.totalPot)}`);
      const best = new Set();
      if (h.ended && h.result) for (const w of h.result.winners) for (const c of (w.best || [])) best.add(c);
      const slot = (c) => (c ? cardHTML(c, { best: best.has(c), dim: best.size > 0 && !best.has(c) }) : '<div class="card slot" aria-hidden="true"></div>');
      if (h.variant === 'tppoker') {
        board.classList.remove('seven');
        const ranks = h.jokerRanks ? h.jokerRanks.map((n) => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[n] || n)).join(', ') : '';
        setHTML(board, `<div class="joker-box">${h.joker ? cardHTML(h.joker) : '<div class="card back" aria-label="Turn card, face down"></div>'}<span>${h.joker ? `Jokers for Teen Patti: ${ranks}` : 'Turn card opens next as the joker'}</span></div>`);
      } else if (h.variant === 'omaha3') {
        const main = [0, 1, 2, 3].map((i) => slot(h.board[i])).join('');
        const rivers = [0, 1, 2].map((i) => slot(h.rivers && h.rivers[i])).join('');
        setHTML(board, `${main}<div class="rivers" title="Three rivers">${rivers}</div>`);
        board.classList.add('seven');
      } else {
        board.classList.remove('seven');
        setHTML(board, [0, 1, 2, 3, 4].map((i) => slot(h.board[i])).join(''));
      }
    } else {
      setHTML(pot, `Pot ${fmt(h.pot)}${h.potLimit ? `<small>Pot limit ${fmt(h.potLimit)}</small>` : ''}`);
      board.classList.remove('seven');
      const joker = h.joker ? `<div class="joker-box">${cardHTML(h.joker)}<span>Jokers: ${h.jokerRanks.map((n) => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[n] || n)).join(', ')}</span></div>` : '';
      setHTML(board, `<div class="stake-chip"><span>Blind ${fmt(h.stake)}</span><span>Seen ${fmt(h.stake * 2)}</span></div>${joker}`);
    }
    let m = '';
    if (h.ended && h.result) {
      m = esc(h.result.message);
      if (v.paused) m += '<span class="sub">Game paused by the host.</span>';
      else if (v.nextHandAt) m += '<span class="sub">Next hand in <span id="nextIn"></span>s</span>';
    } else if (h.sideShow) {
      m = `${esc(nameOf(v, h.sideShow.fromId))} asked ${esc(nameOf(v, h.sideShow.toId))} for a side show`;
    } else if (h.toActId) {
      const actor = v.players.find((p) => p.id === h.toActId);
      if (h.toActId === v.me) m = 'Your move';
      else if (actor && actor.claudeSeat) m = `Waiting on ${esc(actor.name)}<span class="sub">${actor.ownerId === v.me ? 'Say "your move" in your Claude app' : 'Its owner talks to it in their Claude app'}</span>`;
      else m = `${esc(nameOf(v, h.toActId))} to act`;
    } else if (h.kind === 'flop') m = 'All in. Running the board.';
    setHTML(msg, m);
  }

  // ---------- dock: my cards, my actions, my seat ----------
  function renderDock(v) {
    const me = myPlayer(v);
    const h = v.hand;
    const mh = h && h.me && h.inHand ? h.me : null;
    const seated = me && me.seat !== null;
    const myTurn = !!(mh && (mh.legal || mh.sideShowRequest));
    $('#dock').classList.toggle('my-turn', myTurn);
    if (myTurn && !wasMyTurn) beep([[660, 0.12], [990, 0.18]]);
    wasMyTurn = myTurn;

    // my cards
    let handHTML = '';
    if (mh) {
      const wild = wildSet(h);
      if (h.kind === 'flop') {
        const b = new Set(mh.best || []);
        handHTML = `<div class="my-cards${h.variant === 'omaha3' ? ' pairs' : mh.cards.length >= 5 ? ' many' : ''}">${mh.cards.map((c) => cardHTML(c, { best: b.has(c), dim: mh.folded, wild: wildSet(h) })).join('')}</div>`;
        if (mh.handName) handHTML += `<div class="my-hand-name">${esc(mh.handName)}${mh.folded ? '<span class="sub">Folded</span>' : ''}</div>`;
        else if (mh.folded) handHTML += '<div class="my-hand-name">Folded</div>';
      } else {
        const cs = mh.seen && mh.cards ? mh.cards : [null, null, null];
        handHTML = `<div class="my-cards${h.variant === 'omaha3' ? ' pairs' : cs.length >= 5 ? ' many' : ''}">${cs.map((c) => cardHTML(c, { wild, dim: mh.folded })).join('')}</div>`;
        if (!mh.seen && !mh.folded && !h.ended) handHTML += '<button class="btn primary" data-act="see" type="button">See cards</button>';
        else if (mh.handName) handHTML += `<div class="my-hand-name">${esc(mh.handName)}${mh.folded ? '<span class="sub">Packed</span>' : ''}</div>`;
        else if (mh.folded) handHTML += '<div class="my-hand-name">Packed</div>';
      }
    }

    // actions
    let act = '';
    if (!me) act = '';
    else if (!seated) act = '<p class="wait">Pick an open seat to sit down.</p>';
    else if (mh && mh.sideShowRequest) {
      act = `<p class="wait">${esc(nameOf(v, mh.sideShowRequest.fromId))} wants a side show with you.</p>
        <button class="btn primary" data-act="ss-accept" type="button">Accept</button>
        <button class="btn" data-act="ss-deny" type="button">Deny</button><span class="turn-clock" id="turnClock"></span>`;
    } else if (mh && mh.legal) {
      act = h.kind === 'flop' ? pokerActions(v, h, mh.legal) : teenPattiActions(v, h, mh.legal);
      act += '<span class="turn-clock" id="turnClock"></span>';
    } else if (h && h.ended && mh && mh.canShow) {
      act = '<button class="btn" data-act="reveal" type="button">Show my cards</button>';
    } else if (me.stack === 0 && !me.pendingChips && !(mh && !h.ended)) {
      act = me.requested
        ? `<p class="wait">Waiting for the host to approve your buy-in of ${fmt(myRequest(v)?.amount)}.</p><button class="btn small" data-act="cancel-buyin" type="button">Cancel</button>`
        : '<p class="wait">You are out of chips.</p><button class="btn primary" data-act="buyin" type="button">Buy chips</button>';
    } else if (h && !h.ended && mh && !mh.folded) {
      act = `<p class="wait">${h.sideShow ? 'Side show in progress' : `Waiting for ${esc(nameOf(v, h.toActId))}`}</p>`;
    } else if (h && !h.ended && !mh) {
      act = '<p class="wait">You are dealt in from the next hand.</p>';
    } else if (!h && v.paused) {
      act = '<p class="wait">The game starts when the host presses Start.</p>';
    }

    // seat controls
    let seat = '';
    if (seated) {
      const req = myRequest(v);
      if (me.pendingChips) seat += `<span class="wait">+${fmt(me.pendingChips)} after this hand</span>`;
      if (req && me.stack > 0) seat += `<button class="btn small" data-act="cancel-buyin" type="button">Cancel top-up of ${fmt(req.amount)}</button>`;
      else if (me.stack > 0) seat += '<button class="btn small" data-act="buyin" type="button">Top up</button>';
      seat += me.sitOut
        ? '<button class="btn small primary" data-act="back" type="button">I\'m back</button>'
        : '<button class="btn small" data-act="sitout" type="button">Sit out</button>';
      seat += '<button class="btn small ghost" data-act="stand" type="button">Stand up</button>';
    }

    const sig = JSON.stringify([handHTML, act, seat]);
    if (sig === dockSig) return;
    dockSig = sig;
    busy = false;
    const keepRaise = $('#raiseNum') && $('#raiseNum').value;
    setHTML($('#dockHand'), handHTML);
    setHTML($('#dockActions'), act);
    setHTML($('#dockSeat'), seat);
    if (keepRaise && $('#raiseNum')) setRaise(Number(keepRaise));
    else if ($('#raiseNum')) setRaise(Number($('#raiseNum').value));
  }

  function myRequest(v) { return v.requests.find((r) => r.playerId === v.me); }

  function pokerActions(v, h, L) {
    let html = '<button class="btn danger" data-act="fold" type="button">Fold</button>';
    html += L.canCheck
      ? '<button class="btn" data-act="check" type="button">Check</button>'
      : `<button class="btn" data-act="call" type="button">${L.toCall >= L.stack ? 'All-in' : 'Call'} ${fmt(L.toCall)}</button>`;
    if (L.canRaise) {
      const start = L.minRaiseTo;
      html += `<div class="raise-box" data-min="${L.minRaiseTo}" data-max="${L.maxRaiseTo}">
        <div class="raise-quick">
          <button type="button" data-q="min">Min</button>
          <button type="button" data-q="half">Half pot</button>
          <button type="button" data-q="pot">Pot</button>
          <button type="button" data-q="max">${L.potLimit ? 'Max' : 'All-in'}</button>
        </div>
        <div class="raise-row">
          <input type="range" id="raiseRange" min="${L.minRaiseTo}" max="${L.maxRaiseTo}" step="1" value="${start}" aria-label="Raise amount">
          <input type="number" id="raiseNum" min="${L.minRaiseTo}" max="${L.maxRaiseTo}" value="${start}" inputmode="numeric" aria-label="Raise to">
        </div>
      </div>
      <button class="btn primary" data-act="raise" id="raiseBtn" type="button" data-word="${h.currentBet === 0 ? 'Bet' : 'Raise to'}">${h.currentBet === 0 ? 'Bet' : 'Raise to'} ${fmt(start)}</button>`;
    }
    return html;
  }

  function teenPattiActions(v, h, L) {
    let html = '<button class="btn danger" data-act="pack" type="button">Pack</button>';
    if (L.allIn) html += `<button class="btn primary" data-act="allin" type="button">All-in ${fmt(L.allIn)}</button>`;
    else {
      html += `<button class="btn primary" data-act="chaal" type="button">${L.seen ? 'Chaal' : 'Blind'} ${fmt(L.chaal)}</button>`;
      if (L.canRaise) html += `<button class="btn" data-act="raise" type="button">Raise ${fmt(L.raise)}</button>`;
    }
    if (L.canShow) html += `<button class="btn" data-act="show" type="button">Show ${fmt(L.showCost)}</button>`;
    if (L.canSideShow) html += `<button class="btn" data-act="sideshow" type="button">Side show with ${esc(nameOf(v, L.sideShowTarget))}</button>`;
    return html;
  }

  function quickAmount(q) {
    const box = $('.raise-box');
    const L = V && V.hand && V.hand.me && V.hand.me.legal;
    if (!box || !L) return 0;
    const cb = V.hand.currentBet;
    const potAfterCall = L.pot + L.toCall;
    const map = { min: L.minRaiseTo, max: L.maxRaiseTo, pot: cb + potAfterCall, half: cb + Math.floor(potAfterCall / 2) };
    return map[q];
  }

  function setRaise(n) {
    const range = $('#raiseRange'); const num = $('#raiseNum'); const btn = $('#raiseBtn');
    if (!range || !num || !btn) return;
    const min = Number(range.min); const max = Number(range.max);
    const val = Math.max(min, Math.min(max, Math.floor(Number(n) || min)));
    range.value = val; num.value = val;
    const allIn = V && V.hand && V.hand.me && V.hand.me.legal && val === V.hand.me.legal.bet + V.hand.me.legal.stack;
    btn.textContent = allIn ? `All-in ${fmt(val)}` : `${btn.dataset.word} ${fmt(val)}`;
  }

  $('#dock').addEventListener('input', (e) => {
    if (e.target.id === 'raiseRange') setRaise(e.target.value);
    if (e.target.id === 'raiseNum') {
      const range = $('#raiseRange');
      range.value = e.target.value;
      const btn = $('#raiseBtn');
      btn.textContent = `${btn.dataset.word} ${fmt(e.target.value)}`;
    }
  });
  $('#dock').addEventListener('change', (e) => { if (e.target.id === 'raiseNum') setRaise(e.target.value); });
  $('#dock').addEventListener('keydown', (e) => { if (e.target.id === 'raiseNum' && e.key === 'Enter') $('#raiseBtn').click(); });

  $('#dock').addEventListener('click', async (e) => {
    const q = e.target.closest('[data-q]');
    if (q) { setRaise(quickAmount(q.dataset.q)); return; }
    const b = e.target.closest('[data-act]');
    if (!b || !V) return;
    const a = b.dataset.act;
    const h = V.hand;
    if (['fold', 'check', 'call', 'pack', 'chaal', 'allin', 'show', 'sideshow', 'raise'].includes(a)) {
      if (busy) return;
      busy = true;
      for (const x of $$('#dockActions .btn')) x.disabled = true;
      let r;
      if (a === 'raise' && h && h.kind === 'flop') r = await send('raise', { amount: Number($('#raiseNum').value) });
      else r = await send(a);
      if (r.error) { busy = false; dockSig = ''; renderDock(V); }
      return;
    }
    switch (a) {
      case 'see': send('see'); break;
      case 'reveal': send('reveal'); break;
      case 'ss-accept': send('sideshow-reply', { accept: true }); break;
      case 'ss-deny': send('sideshow-reply', { accept: false }); break;
      case 'buyin': openBuyIn(); break;
      case 'cancel-buyin': send('cancel-buyin'); break;
      case 'sitout': send('sitout', { value: true }); break;
      case 'back': send('sitout', { value: false }); break;
      case 'stand': {
        const me = myPlayer(V);
        const inHand = h && !h.ended && h.inHand && h.me && !h.me.folded;
        openModal(`<h2 id="modalTitle">Stand up?</h2>
          <p>${inHand ? 'You will fold this hand. ' : ''}Your ${fmt(me.stack + me.pendingChips)} chips are cashed out to the ledger. Buying back in later counts as a new buy-in.</p>
          <div class="row"><button class="btn" type="button" data-close>Keep my seat</button><button class="btn primary" type="submit">Stand up</button></div>`,
        async () => { await send('stand'); return true; });
        break;
      }
      default: break;
    }
  });

  // ---------- host requests ----------
  function renderRequests(v) {
    const reqs = v.isHost ? v.requests.filter((r) => r.playerId !== v.me) : [];
    for (const r of reqs) if (!seenReqs.has(r.id)) { seenReqs.add(r.id); beep([[523, 0.1], [784, 0.14]]); }
    setHTML($('#requests'), reqs.map((r) => `<div class="request">
      <p>${esc(r.name)} wants to buy in for ${fmt(r.amount)}${v.settings.chipValue ? ` (${rupees(r.amount, v)})` : ''}</p>
      <div class="row"><button class="btn small primary" data-approve="${r.id}" type="button">Approve</button><button class="btn small" data-decline="${r.id}" type="button">Decline</button></div>
    </div>`).join(''));
  }
  $('#requests').addEventListener('click', (e) => {
    const a = e.target.closest('[data-approve]');
    const d = e.target.closest('[data-decline]');
    if (a) send('approve', { reqId: a.dataset.approve });
    if (d) send('decline', { reqId: d.dataset.decline });
  });

  // ---------- side panel ----------
  for (const t of $$('.tab')) t.addEventListener('click', () => { panelTab = t.dataset.tab; renderPanel(V, true); });
  $('#panelBtn').addEventListener('click', () => { $('#panel').classList.toggle('open'); unread = 0; renderPanel(V, true); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('#panel').classList.remove('open'); if (!modalLocked) closeModal(); } });

  function renderPanel(v, force) {
    if (!v) return;
    for (const t of $$('.tab')) t.classList.toggle('active', t.dataset.tab === panelTab);
    for (const b of $$('.tab-body')) b.hidden = b.dataset.body !== panelTab;

    // chat
    const list = $('#chatList');
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    const chatHTML = v.chat.length
      ? v.chat.map((c) => `<li><span class="who">${esc(c.name)}</span>${c.claude ? '<span class="via">via Claude</span>' : ''}${esc(c.text)}</li>`).join('')
      : '<li class="empty">No messages yet. Everyone can hear you too, so this is for links and banter.</li>';
    if (list._html !== chatHTML) {
      setHTML(list, chatHTML);
      if (atBottom || force) list.scrollTop = list.scrollHeight;
    }
    const open = !mq.matches || $('#panel').classList.contains('open');
    if (v.chat.length > lastChatCount && lastChatCount > 0 && (!open || panelTab !== 'chat')) {
      unread += v.chat.length - lastChatCount;
    }
    lastChatCount = v.chat.length;
    if (open && panelTab === 'chat') unread = 0;
    $('#panelBtn').textContent = unread ? `Chat (${unread})` : 'Chat';

    // log
    const log = $('#logList');
    const logHTML = v.log.slice().reverse().map((l) => `<li class="${/^Hand \d+/.test(l.text) ? 'hand-start' : ''}">${esc(l.text)}</li>`).join('') || '<li class="empty">Nothing yet.</li>';
    setHTML(log, logHTML);

    // ledger
    setHTML($('#ledger'), ledgerHTML(v));
  }

  function ledgerHTML(v) {
    const L = v.ledger;
    if (!L.rows.length) return '<div class="ledger"><p class="note">Buy-ins show up here once players sit down.</p></div>';
    const cv = v.settings.chipValue;
    const sign = (n) => (n > 0 ? `+${fmt(n)}` : fmt(n));
    const rows = L.rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${fmt(r.buyIn)}</td><td>${fmt(r.cashOut + r.onTable)}</td>
      <td class="${r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : ''}">${sign(r.net)}${cv ? `<br><span>${r.net < 0 ? '−' : ''}${rupees(Math.abs(r.net), v)}</span>` : ''}</td></tr>`).join('');
    const transfers = L.transfers.length
      ? `<ul class="transfers">${L.transfers.map((t) => `<li>${esc(t.from)} pays ${esc(t.to)} ${cv ? rupees(t.amount, v) : `${fmt(t.amount)} chips`}</li>`).join('')}</ul>`
      : '<p class="note">Everyone is square right now.</p>';
    return `<div class="ledger">
      <table><thead><tr><th>Player</th><th>In</th><th>Now</th><th>Net</th></tr></thead><tbody>${rows}</tbody></table>
      <h3>Settle up</h3>${transfers}
      <p class="note">Now = chips on the table plus chips cashed out. ${cv ? `1 chip = ${rupees(1, v)}.` : ''}</p>
      <button class="btn small" type="button" id="copyLedger">Copy for WhatsApp</button>
    </div>`;
  }

  $('#ledger').addEventListener('click', async (e) => {
    if (e.target.id !== 'copyLedger' || !V) return;
    const v = V; const cv = v.settings.chipValue;
    const lines = [`${v.name}, settle up`];
    for (const r of v.ledger.rows) lines.push(`${r.name}: ${r.net > 0 ? '+' : ''}${fmt(r.net)}${cv ? ` (${r.net < 0 ? '-' : ''}${rupees(Math.abs(r.net), v)})` : ''}`);
    if (v.ledger.transfers.length) {
      lines.push('');
      for (const t of v.ledger.transfers) lines.push(`${t.from} pays ${t.to} ${cv ? rupees(t.amount, v) : `${fmt(t.amount)} chips`}`);
    }
    try { await navigator.clipboard.writeText(lines.join('\n')); toast('Ledger copied'); } catch (err) { window.prompt('Copy the ledger', lines.join('\n')); }
  });

  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = e.target.querySelector('input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    send('chat', { text });
  });

  // People in the call who are not seated.
  function renderWatchers(v) {
    const ws = v.players.filter((p) => p.seat === null && p.connected);
    const box = $('#watchers');
    const ids = ws.map((p) => p.id).join(',');
    if (box._ids !== ids) {
      box._ids = ids;
      box.innerHTML = ws.map((p) => `<div class="watcher" data-pid="${p.id}"><div class="tile"><div class="media"></div></div><span>${esc(p.name)}${p.id === v.me ? ' (you)' : ''}</span></div>`).join('');
    }
    for (const p of ws) {
      const slot = $(`.watcher[data-pid="${p.id}"] .media`, box);
      if (slot) setMedia(slot, p, v);
    }
  }

  // ---------- modals ----------
  let openModalKind = null;
  let modalLocked = false;
  function openModal(html, onSubmit, opts = {}) {
    const m = $('#modal');
    const card = $('.modal-card', m);
    card.innerHTML = `<form novalidate>${html}</form>`;
    openModalKind = opts.kind || 'generic';
    modalLocked = !!opts.locked;
    m.hidden = false;
    const form = $('form', card);
    form.style.display = 'grid'; form.style.gap = '16px';
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!onSubmit) return;
      const ok = await onSubmit(new FormData(form), form);
      if (ok) closeModal();
    });
    for (const b of $$('[data-close]', card)) b.addEventListener('click', closeModal);
    const first = $('input:not([type=hidden]), select, button[type=submit]', card);
    if (first) setTimeout(() => first.focus(), 30);
    if (opts.onOpen) opts.onOpen(form);
  }
  function closeModal() { $('#modal').hidden = true; openModalKind = null; modalLocked = false; }
  $('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal' && !modalLocked) closeModal(); });

  function buyInFields(v, label) {
    const s = v.settings;
    return `<label>${label}<input name="amount" type="number" inputmode="numeric" min="${s.minBuyIn}" max="${s.maxBuyIn}" value="${s.buyIn}" required></label>
      <p id="buyInMoney">${s.chipValue ? `That is ${rupees(s.buyIn, v)}.` : ''} Between ${fmt(s.minBuyIn)} and ${fmt(s.maxBuyIn)} chips.</p>`;
  }
  function wireMoney(form) {
    const inp = form.querySelector('input[name=amount]');
    inp.addEventListener('input', () => {
      const s = V.settings;
      $('#buyInMoney').textContent = `${s.chipValue ? `That is ${rupees(Number(inp.value) || 0, V)}. ` : ''}Between ${fmt(s.minBuyIn)} and ${fmt(s.maxBuyIn)} chips.`;
    });
  }

  function openSit(seat) {
    const v = V;
    if (!v) return;
    const approval = v.isHost || v.settings.autoApprove ? 'Your chips land right away.' : 'The host approves your buy-in before the chips land.';
    const running = v.hand && !v.hand.ended ? ' A hand is running, so you are dealt in from the next one.' : '';
    openModal(`<h2 id="modalTitle">Take a seat</h2>
      <p>${approval}${running}</p>
      ${buyInFields(v, 'Buy-in')}
      <div class="row"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Sit down</button></div>`,
    async (fd) => { const r = await send('sit', { seat, amount: Number(fd.get('amount')) }); return !r.error; },
    { onOpen: wireMoney });
  }

  function openBuyIn() {
    const v = V;
    const live = v.hand && !v.hand.ended && v.hand.inHand;
    const approval = v.isHost || v.settings.autoApprove ? '' : 'The host approves it first. ';
    openModal(`<h2 id="modalTitle">Buy chips</h2>
      <p>${approval}${live ? 'Chips never land mid-hand: they arrive as soon as this hand ends.' : 'Chips land between hands.'}</p>
      ${buyInFields(v, 'Amount')}
      <div class="row"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Buy chips</button></div>`,
    async (fd) => { const r = await send('buyin', { amount: Number(fd.get('amount')) }); return !r.error; },
    { onOpen: wireMoney });
  }

  const TIMES = [[20, '20 seconds'], [30, '30 seconds'], [45, '45 seconds'], [60, '1 minute'], [90, '90 seconds'], [120, '2 minutes'], [0, 'No limit']];

  function openSettings() {
    const v = V;
    if (!v) return;
    const s = v.settings;
    if (!v.isHost) {
      const flop = FLOPV.has(s.variant);
      openModal(`<h2 id="modalTitle">${esc(v.variants[s.variant])}</h2>
        <p>${flop ? `Blinds ${fmt(s.sb)}/${fmt(s.bb)}.` : `Boot ${fmt(s.boot)}. Chaal limit ${s.chaalLimit ? fmt(s.boot * s.chaalLimit) : 'none'}. ${s.potLimit ? `Pot limit ${fmt(s.boot * s.potLimit)}.` : 'No pot limit.'}`}</p>
        <p>Buy-in ${fmt(s.minBuyIn)} to ${fmt(s.maxBuyIn)} chips${s.chipValue ? `, 1 chip = ${rupees(1, v)}` : ''}. ${s.turnTime ? `${s.turnTime} seconds per move.` : 'No move timer.'}</p>
        <p>The host is ${esc(nameOf(v, v.hostId))}. Buy-ins only land between hands.</p>
        <div class="row"><button class="btn primary" type="button" data-close>Got it</button></div>`);
      return;
    }
    const people = v.players.filter((p) => p.id !== v.me);
    openModal(`<h2 id="modalTitle">Table settings</h2>
      <p>Changes apply from the next hand.</p>
      <fieldset><legend>Game</legend><div class="game-choice">
        ${Object.entries(v.variants).map(([k, n]) => `<label><input type="radio" name="variant" value="${k}" ${s.variant === k ? 'checked' : ''}>${esc(n)}</label>`).join('')}
      </div></fieldset>
      <fieldset data-for="flop"><legend>Blinds</legend><div class="grid2">
        <label>Small blind<input name="sb" type="number" min="1" value="${s.sb}"></label>
        <label>Big blind<input name="bb" type="number" min="1" value="${s.bb}"></label>
      </div></fieldset>
      <fieldset data-for="tp"><legend>Teen Patti stakes</legend><div class="grid2">
        <label>Boot<input name="boot" type="number" min="1" value="${s.boot}"></label>
        <label>Chaal limit, in boots<input name="chaalLimit" type="number" min="0" value="${s.chaalLimit}"></label>
        <label>Pot limit, in boots<input name="potLimit" type="number" min="0" value="${s.potLimit}"></label>
      </div><p>Use 0 for no limit. When the pot hits its limit, everyone left shows.</p></fieldset>
      <fieldset><legend>Buy-ins</legend><div class="grid2">
        <label>Usual buy-in<input name="buyIn" type="number" min="1" value="${s.buyIn}"></label>
        <label>Rupees per chip<input name="chipValue" type="number" min="0" step="0.01" value="${s.chipValue}"></label>
        <label>Minimum<input name="minBuyIn" type="number" min="1" value="${s.minBuyIn}"></label>
        <label>Maximum<input name="maxBuyIn" type="number" min="1" value="${s.maxBuyIn}"></label>
      </div>
      <label class="check"><input type="checkbox" name="autoApprove" ${s.autoApprove ? 'checked' : ''}>Approve buy-ins without asking me</label></fieldset>
      <fieldset><legend>Table</legend>
        <label>Table name<input name="name" maxlength="40" value="${esc(v.name)}"></label>
        <label>Time per move<select name="turnTime">${TIMES.map(([t, n]) => `<option value="${t}" ${s.turnTime === t ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      </fieldset>
      <fieldset><legend>AI player</legend>
        <p>Alfred, a bot, takes an empty seat with the usual buy-in and plays every game.${HTTP ? '' : ' Press "Talk to Alfred" at the bottom to voice chat with him while you play.'}</p>
        <button class="btn small" type="button" data-add-ai>Add Alfred to the table</button>
      </fieldset>
      ${people.length ? `<fieldset><legend>Players</legend><ul class="people">${people.map((p) => `<li><span>${esc(p.name)}${p.connected ? '' : ' (away)'}</span><span><button class="btn small" type="button" data-host="${p.id}">Make host</button> <button class="btn small danger" type="button" data-kick="${p.id}">Remove</button></span></li>`).join('')}</ul></fieldset>` : ''}
      <div class="row"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Save settings</button></div>`,
    async (fd) => {
      const patch = {
        variant: fd.get('variant'), name: fd.get('name'), autoApprove: fd.get('autoApprove') === 'on', turnTime: Number(fd.get('turnTime')),
      };
      for (const k of ['sb', 'bb', 'boot', 'chaalLimit', 'potLimit', 'buyIn', 'minBuyIn', 'maxBuyIn', 'chipValue']) patch[k] = Number(fd.get(k));
      const r = await send('settings', { patch });
      if (!r.error) toast('Saved. It applies from the next hand.');
      return !r.error;
    },
    {
      kind: 'settings',
      onOpen: (form) => {
        const sync = () => {
          const val = form.querySelector('input[name=variant]:checked').value;
          const flop = FLOPV.has(val);
          form.querySelector('[data-for=flop]').hidden = !flop;
          form.querySelector('[data-for=tp]').hidden = flop;
        };
        form.addEventListener('change', sync);
        sync();
        form.addEventListener('click', async (e) => {
          const h = e.target.closest('[data-host]');
          const k = e.target.closest('[data-kick]');
          if (e.target.closest('[data-add-ai]')) { const r = await send('add-ai'); if (!r.error) { toast('Alfred sat down.'); closeModal(); } }
          if (h) { const r = await send('make-host', { pid: h.dataset.host }); if (!r.error) closeModal(); }
          if (k) { if (window.confirm('Remove this player? Their chips are cashed out to the ledger.')) { await send('kick', { pid: k.dataset.kick }); k.closest('li').remove(); } }
        });
      },
    });
  }

  // ---------- play against your Claude ----------
  // Your own Claude takes a seat as your opponent. You add a private link to your Claude app (a custom
  // connector) and Claude plays that seat through its tools, on your own Claude plan, while you talk.
  // Claude Poker never touches your Claude account, and Claude only ever sees its own cards.
  const loadClaudeKey = () => { try { return localStorage.getItem(K('claude-key')) || ''; } catch (e) { return ''; } };
  const saveClaudeKey = (k) => { try { localStorage.setItem(K('claude-key'), k); } catch (e) { /* private mode */ } };
  function claudeLink(key) { return `${location.origin}${BASE}/mcp/${key}`; }
  const myClaude = () => (V ? V.players.find((p) => p.claudeSeat && p.ownerId === V.me) : null);
  function pointClaude() {
    return new Promise((res) => socket.emit('claude-key', { claudeKey: loadClaudeKey() }, (r) => {
      if (r && r.key) saveClaudeKey(r.key);
      res(r || { error: 'Could not reach the table' });
    }));
  }
  // Start-a-table in one go: you sit, your Claude sits across the table, then you get its link.
  async function startVersusClaude() {
    if (!myPlayer(V) || myPlayer(V).seat === null) await send('sit', { seat: 0, amount: V.settings.buyIn });
    if (!myClaude()) await send('add-claude');
    openClaude();
  }
  async function openClaude() {
    if (!HTTP) {
      openModal(`<h2 id="modalTitle">Play against your Claude</h2>
        <p>Claude connects from the internet, so it needs the hosted Claude Poker, not this local copy. Play at anshmamgain.com/claudepoker, or deploy your own copy to Vercel.</p>
        <div class="row"><button class="btn primary" type="button" data-close>Got it</button></div>`);
      return;
    }
    if (!myClaude()) {
      const r = await send('add-claude');
      if (r.error) return;
    }
    const r = await pointClaude();
    if (!r.key) { toast(r.error || 'Could not make your Claude link', 'error'); return; }
    const link = claudeLink(r.key);
    const c = myClaude();
    const status = c && c.claude ? '<p class="claude-status on">Your Claude is connected and in its seat.</p>' : '<p class="claude-status">Your Claude has a seat. It joins the game once you add the link below.</p>';
    openModal(`<h2 id="modalTitle">Play against your Claude</h2>
      ${status}
      <ol class="steps">
        <li>Copy your private link.</li>
        <li>In Claude on the web or the desktop app, open <b>Customize &gt; Connectors</b>, press <b>Add</b>, then <b>Add custom connector</b>. Paste the link and press <b>Add</b>. Works on your Claude plan. No API key.</li>
        <li>On your phone, open the Claude app, start voice mode and say <i>"Let's play poker. Look at the table."</i> When the table says <b>Waiting on Claude</b>, say <i>"your move"</i>. Set the tools to <b>Always allow</b> so voice never stops to ask.</li>
      </ol>
      <div class="linkbox"><input readonly value="${esc(link)}" aria-label="Your private Claude link"><button class="btn primary" type="button" data-copy>Copy</button></div>
      <p class="hint">Claude sees only its own cards, and you see only yours. Keep the link private: it plays your Claude's seat. It follows you to every table where you seat your Claude.</p>
      <div class="row"><button class="btn" type="button" data-close>Done</button>${V && V.isHost && V.paused ? '<button class="btn primary" type="button" data-start>Start the game</button>' : ''}</div>`, null, {
      onOpen: (form) => {
        form.querySelector('[data-copy]').addEventListener('click', async () => {
          const input = form.querySelector('.linkbox input');
          track('claude_link_copied');
          try { await navigator.clipboard.writeText(input.value); toast('Link copied. Paste it into Claude.'); } catch (e) { input.select(); }
        });
        const st = form.querySelector('[data-start]');
        if (st) st.addEventListener('click', async () => { const r2 = await send('start'); if (!r2.error) closeModal(); });
      },
    });
  }
  $('#claudeBtn').addEventListener('click', openClaude);

  $('#settingsBtn').addEventListener('click', openSettings);
  $('#gamePill').addEventListener('click', openSettings);
  $('#feltGame').addEventListener('click', openSettings);
  $('#startBtn').addEventListener('click', () => { if (V) send(V.paused ? 'start' : 'pause'); });
  $('#inviteBtn').addEventListener('click', async () => {
    const url = `${location.origin}${BASE}/t/${code}`;
    if (navigator.share && mq.matches) {
      try { await navigator.share({ title: 'Claude Poker', text: `Join ${V ? V.name : 'the table'} on Claude Poker`, url }); return; } catch (e) { /* fall through to copy */ }
    }
    try { await navigator.clipboard.writeText(url); toast('Invite link copied. Paste it in the group.'); } catch (e) { window.prompt('Copy this invite link', url); }
  });

  // ---------- clocks ----------
  setInterval(() => {
    if (!V) return;
    const now = Date.now() + skew;
    const h = V.hand;
    if (h && h.deadline && !h.ended) {
      const total = (h.sideShow ? Math.min(V.settings.turnTime || 20, 20) : V.settings.turnTime) * 1000;
      const left = Math.max(0, h.deadline - now);
      const frac = total ? Math.min(1, left / total) : 0;
      for (const { el } of seatEls) {
        if (!el.classList.contains('turn')) continue;
        const i = $('.timer i', el);
        i.style.width = `${frac * 100}%`;
        i.classList.toggle('low', left < 8000);
      }
      const tc = $('#turnClock');
      if (tc) tc.textContent = `${Math.ceil(left / 1000)}s`;
    }
    const nx = $('#nextIn');
    if (nx && V.nextHandAt) nx.textContent = String(Math.max(0, Math.ceil((V.nextHandAt - now) / 1000)));
  }, 200);

  boot();
})();
