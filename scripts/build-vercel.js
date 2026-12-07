'use strict';
// Build the static site for Vercel: public/ goes to dist/homapoker/, and the page is set to talk
// plain HTTP (net.js) instead of Socket.IO, since Vercel has no long-running server.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASE = '/homapoker';
const OUT = path.join(ROOT, 'dist', BASE.slice(1));

fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'public'))) {
  if (f === 'index.html') continue;
  fs.copyFileSync(path.join(ROOT, 'public', f), path.join(OUT, f));
}
const config = JSON.stringify({ base: BASE, socket: '', mode: 'http' });
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
  .replace(/<script src="%BASE%\/socket\.io\/socket\.io\.js"><\/script>\n?/, '')
  .replaceAll('%BASE%', BASE)
  .replace('<!--CONFIG-->', `<script>window.HOMA_CONFIG=${config}</script>`);
if (html.includes('%BASE%') || html.includes('socket.io')) throw new Error('page still points at Socket.IO');
fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log(`built ${path.relative(ROOT, OUT)}: ${fs.readdirSync(OUT).length} files`);
