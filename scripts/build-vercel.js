'use strict';
// Build the static site for Vercel. public/ is copied to dist/claudepoker/ (the home) and to dist/homapoker/
// (the old path, kept working), and the page is set to talk plain HTTP (net.js) instead of Socket.IO,
// since Vercel has no long-running server.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASES = ['/claudepoker', '/homapoker'];

fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
for (const BASE of BASES) {
  const OUT = path.join(ROOT, 'dist', BASE.slice(1));
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'public'))) {
    if (f === 'index.html') continue;
    fs.copyFileSync(path.join(ROOT, 'public', f), path.join(OUT, f));
  }
  const config = JSON.stringify({ base: BASE, socket: '', mode: 'http' });
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace(/<script src="%BASE%\/socket\.io\/socket\.io\.js"><\/script>\n?/, '')
    .replaceAll('%BASE%', BASE)
    .replace('<!--CONFIG-->', `<script>window.POKER_CONFIG=${config}</script>`);
  if (html.includes('%BASE%') || html.includes('socket.io')) throw new Error('page still points at Socket.IO');
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  console.log(`built dist${BASE}: ${fs.readdirSync(OUT).length} files`);
}
