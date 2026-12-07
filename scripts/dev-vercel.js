'use strict';
// Run the Vercel build locally, with the same routes as vercel.json and an in-memory Redis.
//   node scripts/build-vercel.js && node scripts/dev-vercel.js     then open http://localhost:7891/homapoker/
const http = require('http');
const fs = require('fs');
const path = require('path');
const { handle } = require('../server/serverless');

const DIST = path.join(__dirname, '..', 'dist');
const PORT = Number(process.env.PORT) || 7891;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const api = url.pathname.match(/^\/homapoker\/api\/([a-z-]+)$/);
  if (api) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const out = await handle(api[1], body);
      res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out.json));
    });
    return;
  }
  if (url.pathname === '/' || url.pathname === '/homapoker') { res.writeHead(302, { Location: '/homapoker/' }); res.end(); return; }
  let file = url.pathname.startsWith('/homapoker/t/') ? '/homapoker/index.html' : url.pathname;
  if (file.endsWith('/')) file += 'index.html';
  const full = path.join(DIST, path.normalize(file));
  if (!full.startsWith(DIST) || !fs.existsSync(full)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(full).pipe(res);
}).listen(PORT, () => console.log(`HOMA (Vercel mode) on http://localhost:${PORT}/homapoker/`));
