'use strict';
// Redis over HTTP (Upstash REST), so it works from serverless functions.
// With no Redis configured it falls back to an in-memory copy, for local runs and tests only.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';

async function pipeline(cmds) {
  if (!URL_) return memory.run(cmds);
  const r = await fetch(`${URL_.replace(/\/+$/, '')}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds.map((c) => c.map(String))),
  });
  if (!r.ok) throw new Error(`redis http ${r.status}`);
  const out = await r.json();
  return out.map((x) => { if (x.error) throw new Error(`redis: ${x.error}`); return x.result; });
}

// ---- in-memory stand-in: just the commands Claude Poker uses ----
const memory = {
  kv: new Map(),
  exp: new Map(),
  alive(k) {
    const e = this.exp.get(k);
    if (e && e <= Date.now()) { this.kv.delete(k); this.exp.delete(k); }
    return this.kv.has(k);
  },
  get(k) { return this.alive(k) ? this.kv.get(k) : null; },
  run(cmds) {
    return cmds.map(([cmd, ...a]) => {
      switch (String(cmd).toUpperCase()) {
        case 'GET': return this.get(a[0]);
        case 'MGET': return a.map((k) => this.get(k));
        case 'SET': {
          const [k, v, ...opt] = a;
          const o = opt.map((x) => String(x).toUpperCase());
          if (o.includes('NX') && this.alive(k)) return null;
          this.kv.set(k, String(v));
          this.exp.delete(k);
          const px = o.indexOf('PX'); const ex = o.indexOf('EX');
          if (px >= 0) this.exp.set(k, Date.now() + Number(opt[px + 1]));
          if (ex >= 0) this.exp.set(k, Date.now() + Number(opt[ex + 1]) * 1000);
          return 'OK';
        }
        case 'DEL': { let n = 0; for (const k of a) { if (this.alive(k)) n++; this.kv.delete(k); this.exp.delete(k); } return n; }
        case 'GETDEL': { const v = this.get(a[0]); this.kv.delete(a[0]); this.exp.delete(a[0]); return v; }
        case 'APPEND': { const v = (this.get(a[0]) || '') + a[1]; this.kv.set(a[0], v); return v.length; }
        case 'EXPIRE': if (this.alive(a[0])) { this.exp.set(a[0], Date.now() + Number(a[1]) * 1000); return 1; } return 0;
        case 'HSET': {
          const h = this.alive(a[0]) && typeof this.kv.get(a[0]) === 'object' ? this.kv.get(a[0]) : {};
          for (let i = 1; i < a.length; i += 2) h[a[i]] = String(a[i + 1]);
          this.kv.set(a[0], h);
          return 1;
        }
        case 'HDEL': { const h = this.get(a[0]); if (h && typeof h === 'object') for (const f of a.slice(1)) delete h[f]; return 1; }
        case 'HGETALL': { const h = this.get(a[0]); return h && typeof h === 'object' ? Object.entries(h).flat() : []; }
        default: throw new Error(`memory redis: ${cmd} not supported`);
      }
    });
  },
};

module.exports = { pipeline, usingMemory: !URL_ };
