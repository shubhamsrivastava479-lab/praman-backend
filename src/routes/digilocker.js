const express = require('express');
const svc = require('../services/digilocker');
const { rateLimit } = require('../services/security');
const router = express.Router();
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Where DigiLocker sends the person back after they log in. Public page; shows no case data.
router.get('/return', rateLimit({ windowMs: 60_000, max: 30, name: 'dgl-return' }), async (req, res) => {
  const q = req.query || {};
  const r = await svc.onReturn({ sid: String(q.s || '').slice(0, 80), code: String(q.code || ''), transactionId: String(q.transaction_id || '').slice(0, 80) }).catch(() => ({ ok: false, message: 'Something went wrong. Please ask the sender for a new link.' }));
  res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DigiLocker</title><body style="font-family:system-ui,sans-serif;max-width:440px;margin:15vh auto;padding:0 20px;text-align:center"><h2 style="color:${r.ok ? '#1f7a6c' : '#b23a2c'}">${r.ok ? '✓' : '!'} DigiLocker</h2><p>${esc(r.message)}</p><p style="color:#777;font-size:13px">Praman by SatyaSakshi</p></body>`);
});
module.exports = router;
