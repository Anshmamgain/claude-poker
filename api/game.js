'use strict';
// Vercel entry for the game. vercel.json rewrites /claudepoker/api/:op (and the old /homapoker path) here as ?op=:op.
const { handle } = require('../server/serverless');

module.exports = async (req, res) => {
  const op = String((req.query && req.query.op) || '').replace(/[^a-z-]/g, '');
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  if (!body || typeof body !== 'object') body = {};
  const out = await handle(op, body);
  res.statusCode = out.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(out.json));
};
