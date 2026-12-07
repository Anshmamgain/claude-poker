'use strict';
// Build the static site for Vercel. public/ is copied to dist/claudepoker/ (the home) and to dist/homapoker/
// (the old path, kept working), and the page is set to talk plain HTTP (net.js) instead of Socket.IO,
// since Vercel has no long-running server.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASES = ['/claudepoker', '/homapoker'];
const CLARITY = 'zpgxd6n9as'; // Microsoft Clarity project, shared with anshmamgain.com

fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
for (const BASE of BASES) {
  const OUT = path.join(ROOT, 'dist', BASE.slice(1));
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'public'))) {
    if (f === 'index.html') continue;
    fs.copyFileSync(path.join(ROOT, 'public', f), path.join(OUT, f));
  }
  const config = JSON.stringify({ base: BASE, socket: '', mode: 'http' });
  const analytics = [
    '<script>window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };</script>',
    // Root path on purpose: behind anshmamgain.com the visit counts in the main site's Web Analytics,
    // next to the rest of the site; on homa-poker.vercel.app it counts in this project's.
    '<script defer src="/_vercel/insights/script.js"></script>',
    `<script>(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window, document, "clarity", "script", "${CLARITY}");</script>`,
  ].join('\n  ');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace(/<script src="%BASE%\/socket\.io\/socket\.io\.js"><\/script>\n?/, '')
    .replaceAll('%BASE%', BASE)
    .replace('<!--CONFIG-->', `<script>window.POKER_CONFIG=${config}</script>`)
    .replace('<!--ANALYTICS-->', analytics);
  if (html.includes('%BASE%') || html.includes('socket.io')) throw new Error('page still points at Socket.IO');
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  console.log(`built dist${BASE}: ${fs.readdirSync(OUT).length} files`);
}
