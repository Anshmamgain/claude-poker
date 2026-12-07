/* Claude Poker over plain HTTP, for serverless hosting (Vercel). It gives app.js and rtc.js the same
   emit/on surface as a Socket.IO socket, and polls the server for changes about once a second. */
(() => {
  'use strict';

  function connect(base) {
    const api = `${base}/api`;
    const handlers = {};
    const fire = (ev, x) => { for (const f of handlers[ev] || []) { try { f(x); } catch (e) { console.error(e); } } };
    let me = null; // { code, playerId, token, sid }
    let ver = null;
    let last = null;
    let skew = 0;
    let timer = null;
    let polling = false;
    let stopped = false;
    let fails = 0;
    let lastPing = 0;
    let fastUntil = 0;
    let outbox = [];
    let flushTimer = null;
    const present = new Map();

    async function post(op, body) {
      const r = await fetch(`${api}/${op}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store',
      });
      try { return await r.json(); } catch (e) { return { error: 'The table did not answer. Try again.' }; }
    }
    const auth = () => ({ code: me.code, playerId: me.playerId, token: me.token, sid: me.sid });
    const stop = () => { stopped = true; clearTimeout(timer); };

    function take(r) {
      if (!r) return;
      if (r.mail && r.mail.length) { fastUntil = Date.now() + 15000; for (const m of r.mail) fire('rtc-signal', m); }
      if (r.gone) { stop(); fire('gone'); return; }
      if (r.kicked) { stop(); fire('kicked'); return; }
      if (r.replaced) { stop(); fire('replaced'); return; }
      if (r.state) {
        ver = r.v;
        last = r.state;
        skew = r.state.now - Date.now();
        for (const p of r.state.players) {
          if (present.get(p.id) && !p.connected) fire('rtc-peer-left', { id: p.id });
          present.set(p.id, !!p.connected);
        }
        fire('state', r.state);
      }
    }

    // Poll fast while video is connecting, about once a second in a hand, slower when idle or hidden,
    // and right after a turn clock or the next deal falls due.
    function nextDelay() {
      if (document.hidden) return 4000;
      if (Date.now() < fastUntil) return 350;
      const v = last;
      let d = v && v.hand && !v.hand.ended ? 900 : 1600;
      for (const t of [v && v.hand && !v.hand.ended && v.hand.deadline, v && v.nextHandAt]) {
        if (!t) continue;
        const wait = t - skew - Date.now() + 150;
        if (wait > 0) d = Math.min(d, wait);
      }
      return Math.max(250, d);
    }
    function schedule(ms) {
      clearTimeout(timer);
      if (!stopped && me) timer = setTimeout(poll, ms ?? nextDelay());
    }
    async function poll() {
      if (!me || stopped) return;
      if (polling) { schedule(); return; }
      polling = true;
      const ping = Date.now() - lastPing > 8000;
      try {
        const r = await post('poll', { ...auth(), v: ver, ping: ping ? 1 : 0 });
        if (ping) lastPing = Date.now();
        fails = 0;
        take(r);
      } catch (e) {
        fails += 1;
        if (fails === 3) fire('disconnect');
      }
      polling = false;
      schedule();
    }

    function flush() {
      flushTimer = null;
      if (!me) { outbox = []; return; }
      const batch = outbox.splice(0, 60);
      if (batch.length) post('signal', { ...auth(), batch }).catch(() => {});
      if (outbox.length) flushTimer = setTimeout(flush, 60);
    }

    document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(0); });
    window.addEventListener('pagehide', () => {
      if (!me || stopped) return;
      try { navigator.sendBeacon(`${api}/leave`, new Blob([JSON.stringify(auth())], { type: 'application/json' })); } catch (e) { /* best effort */ }
    });

    const socket = {
      on(ev, f) { (handlers[ev] ||= []).push(f); return socket; },
      emit(ev, data = {}, cb) {
        const done = (r) => { if (typeof cb === 'function') cb(r); };
        const fail = () => done({ error: 'Could not reach the table. Check your connection.' });
        switch (ev) {
          case 'create':
          case 'join':
            post(ev, data).then((r) => {
              if (r.ok) { me = { code: r.code, playerId: r.playerId, token: r.token, sid: r.sid }; stopped = false; lastPing = Date.now(); }
              done(r);
              if (r.ok) { take(r); schedule(); }
            }).catch(fail);
            break;
          case 'peek':
            post('peek', data).then(done).catch(fail);
            break;
          case 'act':
            if (!me) { done({ error: 'Rejoin the table' }); break; }
            post('act', { ...auth(), msg: data }).then((r) => { done(r); take(r); schedule(); }).catch(fail);
            break;
          case 'rtc-ready':
            if (!me) break;
            fastUntil = Date.now() + 15000;
            post('rtc', auth()).then((r) => { if (r.peers) fire('rtc-peers', r.peers); schedule(300); }).catch(() => {});
            break;
          case 'rtc-signal':
            if (!me) break;
            fastUntil = Date.now() + 15000;
            outbox.push({ to: data.to, data: data.data });
            if (!flushTimer) flushTimer = setTimeout(flush, 60);
            break;
          case 'claude-key':
            if (!me) { done({ error: 'Sit at a table first' }); break; }
            post('claude-key', { ...auth(), claudeKey: data.claudeKey || '' }).then(done).catch(fail);
            break;
          case 'ai-voice':
            done({ error: 'Voice chat with an AI player needs Claude Poker on its own server. Here they play without voice.' });
            break;
          default:
            break; // ai-mic and the rest need a long-running server
        }
      },
    };
    return socket;
  }

  window.HomaNet = { connect };
})();
