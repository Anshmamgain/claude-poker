'use strict';
// AI players in serverless mode: no timers and no voice. Each request plays any AI turn that is due.
// The same equity strategy as the voice-off path in seat.js.
const { equity, decide } = require('./brain');
const { act } = require('../actions');

function isMyTurn(v) {
  const h = v.hand;
  return !!(h && !h.ended && h.me && (h.me.legal || h.me.sideShowRequest));
}

function turnKey(v) {
  const h = v.hand;
  return `${v.handNo}|${h.street || ''}|${(h.board || []).length}|${h.me.sideShowRequest ? 'ss' : ''}|${JSON.stringify(h.me.legal || {})}`;
}

// Returns true if any AI player changed something.
function aiStep(room, now) {
  room.aiState ||= {};
  let did = false;
  for (const p of room.players.values()) {
    // A Claude seat is played from its owner's Claude app. Here we only keep it seated and bought in.
    if (p.claudeSeat && !p.kicked && p.seat !== null) {
      if (p.sitOut && !room.setSitOut(p.id, false)) did = true;
      const st = (room.aiState[p.id] ||= {});
      const asked = room.requests.some((r) => r.playerId === p.id);
      if (p.stack === 0 && !p.pendingChips && !room.inLiveHand(p.id) && !asked && st.rebuyHand !== room.handNo) {
        st.rebuyHand = room.handNo;
        act(room, p.id, { type: 'buyin', amount: room.settings.buyIn });
        did = true;
      }
      continue;
    }
    if (!p.ai || p.kicked || p.seat === null) continue;
    const st = (room.aiState[p.id] ||= {});
    if (p.sitOut && !room.setSitOut(p.id, false)) did = true;
    const inHand = room.inLiveHand(p.id);
    const asked = room.requests.some((r) => r.playerId === p.id);
    if (p.stack === 0 && !p.pendingChips && !inHand && !asked && st.rebuyHand !== room.handNo) {
      st.rebuyHand = room.handNo;
      if (!act(room, p.id, { type: 'buyin', amount: room.settings.buyIn })) room.addChat(p.id, `Rebuying for ${room.settings.buyIn}. Again.`);
      did = true;
    }
    const v = room.viewFor(p.id);
    if (!isMyTurn(v)) { if (st.turn) { st.turn = null; did = true; } continue; }
    const key = turnKey(v);
    if (!st.turn || st.turn.key !== key) {
      const tt = room.settings.turnTime;
      const cap = tt ? Math.max(1500, tt * 1000 - 4000) : Infinity;
      st.turn = { key, at: now + Math.min(900 + Math.random() * 1600, cap) };
      did = true;
      continue;
    }
    if (st.turn.at > now) continue;
    st.turn = null;
    const err = act(room, p.id, decide(v, equity(v)));
    if (err) {
      // Never stall the table: fall back to the safest legal move.
      const L = v.hand.me.legal || {};
      const safe = v.hand.kind === 'flop' ? (L.canCheck ? 'check' : 'fold') : 'pack';
      act(room, p.id, v.hand.me.sideShowRequest ? { type: 'sideshow-reply', accept: false } : { type: safe });
    }
    did = true;
  }
  return did;
}

function aiDueAt(room) {
  const t = Object.values(room.aiState || {}).map((s) => s.turn && s.turn.at).filter(Boolean);
  return t.length ? Math.min(...t) : null;
}

module.exports = { aiStep, aiDueAt };
