'use strict';
// Save a whole table, live hand included, as plain JSON, and bring it back as working objects.
// Serverless mode needs this: every request loads the table, plays it forward, and saves it again.
const { Room } = require('./room');
const { FlopHand } = require('./games/flop');
const { TeenPattiHand } = require('./games/teenpatti');

const CLASSES = { Room, FlopHand, TeenPattiHand };
// Live links and timers are rebuilt on load, never saved. Only these classes carry them.
const SKIP = {
  Room: new Set(['nextTimer', 'onChange', 'broadcast', 'ai']),
  FlopHand: new Set(['room', 'timer', 'pending']),
  TeenPattiHand: new Set(['room', 'timer', 'pending']),
};
const NONE = new Set();

function enc(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'function') return undefined;
  if (typeof v !== 'object') return v;
  if (v instanceof Map) return { __m: [...v].map(([k, x]) => [k, enc(x)]) };
  if (v instanceof Set) return { __s: [...v].map(enc) };
  if (Array.isArray(v)) return v.map(enc);
  const o = {};
  const cls = v.constructor && v.constructor !== Object ? v.constructor.name : null;
  if (cls) {
    if (!CLASSES[cls]) throw new Error(`cannot save a ${cls}`);
    o.__c = cls;
  }
  const skip = (cls && SKIP[cls]) || NONE;
  for (const k of Object.keys(v)) {
    if (skip.has(k)) continue;
    const x = enc(v[k]);
    if (x !== undefined) o[k] = x;
  }
  return o;
}

function dec(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(dec);
  if (v.__m) return new Map(v.__m.map(([k, x]) => [k, dec(x)]));
  if (v.__s) return new Set(v.__s.map(dec));
  const o = v.__c ? Object.create(CLASSES[v.__c].prototype) : {};
  for (const k of Object.keys(v)) if (k !== '__c') o[k] = dec(v[k]);
  return o;
}

function save(room) {
  return JSON.stringify(enc(room));
}

function load(json) {
  const room = dec(typeof json === 'string' ? JSON.parse(json) : json);
  room.lazy = true;
  room.nextTimer = null;
  room.onChange = () => {};
  room.broadcast = () => {};
  room.ai = new Map();
  if (room.hand) {
    room.hand.room = room;
    room.hand.timer = null;
    room.hand.pending = null;
  }
  return room;
}

module.exports = { save, load };
