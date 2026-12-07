'use strict';
// Vercel entry for the Claude connector. vercel.json rewrites /claudepoker/mcp and /claudepoker/mcp/:key here.
const { handleMcp } = require('../server/claude');

module.exports = async (req, res) => {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  const out = await handleMcp({
    method: req.method,
    key: req.query && req.query.key,
    auth: req.headers.authorization,
    body: body && typeof body === 'object' ? body : { jsonrpc: '2.0', id: null, method: '' },
  });
  res.statusCode = out.status;
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(out.headers || {})) res.setHeader(k, v);
  if (out.json === undefined) { res.end(); return; }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(out.json));
};
