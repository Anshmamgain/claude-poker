'use strict';
// Every table action, from people and from AI players alike. Shared by the socket server and the serverless API.
const GAME_ACTIONS = new Set(['fold', 'check', 'call', 'raise', 'allin', 'pack', 'chaal', 'see', 'show', 'sideshow', 'sideshow-reply']);

// hooks: onKick(pid), onAiAdded(pid), onBecomeAi(pid). Each is optional.
function act(room, pid, msg = {}, hooks = {}) {
  let err = null;
  const t = msg.type;
  try {
    if (GAME_ACTIONS.has(t)) {
      err = room.hand ? room.hand.act(pid, msg) : 'No hand is running';
    } else {
      switch (t) {
        case 'reveal': err = room.hand ? room.hand.reveal(pid) : 'No hand to show'; break;
        case 'sit': err = room.sit(pid, msg.seat, msg.amount); break;
        case 'buyin': err = room.requestBuyIn(pid, msg.amount); break;
        case 'cancel-buyin': err = room.cancelRequest(pid); break;
        case 'approve': err = room.decideRequest(pid, msg.reqId, true); break;
        case 'decline': err = room.decideRequest(pid, msg.reqId, false); break;
        case 'stand': err = room.standUp(pid); break;
        case 'sitout': err = room.setSitOut(pid, msg.value); break;
        case 'start': err = room.setPaused(pid, false); break;
        case 'pause': err = room.setPaused(pid, true); break;
        case 'settings': err = room.updateSettings(pid, msg.patch || {}); break;
        case 'make-host': err = room.makeHost(pid, msg.pid); break;
        case 'kick': {
          err = room.kick(pid, msg.pid);
          if (!err && hooks.onKick) hooks.onKick(msg.pid);
          break;
        }
        case 'chat': err = room.addChat(pid, msg.text); break;
        case 'media': {
          const p = room.get(pid);
          p.media = { mic: !!msg.mic, cam: !!msg.cam };
          break;
        }
        case 'add-claude': {
          const r = room.addClaude(pid);
          err = r.error || null;
          break;
        }
        case 'add-ai': {
          const r = room.addAi(pid);
          err = r.error || null;
          if (!err && hooks.onAiAdded) hooks.onAiAdded(r.pid);
          break;
        }
        case 'become-ai': {
          err = room.becomeAi(pid, msg.notes);
          if (!err && hooks.onBecomeAi) hooks.onBecomeAi(pid);
          break;
        }
        default: err = 'Unknown request';
      }
    }
  } catch (e) {
    console.error('action failed', t, e);
    err = 'Something went wrong on the server';
  }
  return err;
}

module.exports = { act, GAME_ACTIONS };
