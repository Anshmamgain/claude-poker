'use strict';
// Run the Vercel build locally, with the same routes as vercel.json and an in-memory Redis.
//   npm run dev:vercel     then open http://localhost:7891/claudepoker/
const http = require('http');
const fs = require('fs');
const path = require('path');
const { handle } = require('../server/serverless');
const { handleMcp } = require('../server/claude');

const DIST = path.join(__dirname, '..', 'dist');
const PORT = Number(process.env.PORT) || 7891;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve(null); } });
  });
}
function send(res, out) {
  res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(out.headers || {}) });
  res.end(out.json === undefined ? '' : JSON.stringify(out.json));
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const api = url.pathname.match(/^\/(claudepoker|homapoker)\/api\/([a-z-]+)$/);
  if (api) { send(res, await handle(api[2], (await readJson(req)) || {})); return; }
  const mcp = url.pathname.match(/^\/(claudepoker|homapoker)\/mcp(?:\/([\w-]+))?$/);
  if (mcp) { send(res, await handleMcp({ method: req.method, key: mcp[2], auth: req.headers.authorization, body: await readJson(req) })); return; }
  if (url.pathname === '/' || url.pathname === '/claudepoker') { res.writeHead(302, { Location: '/claudepoker/' }); res.end(); return; }
  if (url.pathname === '/homapoker') { res.writeHead(302, { Location: '/homapoker/' }); res.end(); return; }
  const t = url.pathname.match(/^\/(claudepoker|homapoker)\/t\//);
  let file = t ? `/${t[1]}/index.html` : url.pathname;
  if (file.endsWith('/')) file += 'index.html';
  const full = path.join(DIST, path.normalize(file));
  if (!full.startsWith(DIST) || !fs.existsSync(full)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(full).pipe(res);
}).listen(PORT, () => console.log(`Claude Poker (Vercel mode) on http://localhost:${PORT}/claudepoker/`));
