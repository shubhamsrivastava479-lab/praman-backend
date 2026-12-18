const express = require('express');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');
const gl = require('../services/gridlines');
const dgl = require('../services/digilocker');

const router = express.Router();
router.use(requireAuth);

// What checks exist and which are switched on.
router.get('/catalog', (req, res) => res.json({ checks: gl.catalog().filter(c => c.ready).map(({ confirmed, ...c }) => c) }));

// Run one check. body: { input:{...}, caseId?, consent? }
router.post('/run/:api', async (req, res) => {
  if (!gl.APIS[req.params.api]) return res.status(404).json({ error: 'Unknown check.' });
  const b = req.body || {};
  await db.read();
  if (b.caseId && !db.data.cases.find(c => c.id === b.caseId && c.vendorId === req.user.vendorRootId)) return res.status(404).json({ error: 'Case not found' });
  if (req.params.api === 'digilocker') {
    if (!b.caseId) return res.status(400).json({ error: 'Open a case first, then start DigiLocker from it.' });
    try {
      const s = await dgl.start({ req, user: req.user, caseId: b.caseId, mobile: (b.input || {}).mobile, consent: b.consent === true });
      return res.json({ ok: true, sessionId: s.id, authorizationUrl: s.authorizationUrl, data: { authorization_url: s.authorizationUrl, status: s.status } });
    } catch (e) {
      const code = e.code || 'ERROR';
      return res.status(code === 'WALLET_LOW' ? 402 : code === 'INVALID' ? 400 : code === 'NOT_CONFIGURED' ? 503 : 502).json({ error: code === 'INVALID' || code === 'WALLET_LOW' ? e.message : gl.vendorReason(code), code });
    }
  }
  try {
    const { txn, result } = await gl.call({ api: req.params.api, input: b.input, user: req.user, vendorId: req.user.vendorRootId, caseId: b.caseId || null, consent: b.consent === true });
    res.json({ ok: true, transactionId: txn.id, data: result.data });
  } catch (e) {
    const code = e.code || 'ERROR';
    const msg = code === 'INVALID' || code === 'WALLET_LOW' ? e.message : gl.vendorReason(code);
    res.status(code === 'WALLET_LOW' ? 402 : code === 'INVALID' ? 400 : code === 'NOT_CONFIGURED' ? 503 : 502).json({ error: msg, code, transactionId: e.txn ? e.txn.id : undefined });
  }
});

// This firm's own history (no provider error text).
router.get('/transactions', async (req, res) => {
  await db.read();
  const q = req.query || {};
  let list = (db.data.apiTransactions || []).filter(t => t.vendorId === req.user.vendorRootId);
  if (q.caseId) list = list.filter(t => t.caseId === q.caseId);
  if (q.api) list = list.filter(t => t.api === q.api);
  list = list.slice(-Math.min(+q.limit || 100, 500)).reverse();
  res.json({ transactions: list.map(t => ({ id: t.id, at: t.at, api: t.api, label: t.label, caseRef: t.caseRef, caseId: t.caseId, status: t.status, input: t.input, ms: t.ms, resultId: t.resultId || null, refunded: !!t.refunded, by: t.userEmail })) });
});

// The stored data of one check.
router.get('/transactions/:id/result', async (req, res) => {
  await db.read();
  const t = (db.data.apiTransactions || []).find(x => x.id === req.params.id && x.vendorId === req.user.vendorRootId);
  if (!t) return res.status(404).json({ error: 'Not found' });
  const r = (db.data.apiResults || []).find(x => x.txnId === t.id);
  if (!r) return res.status(404).json({ error: 'No stored data for this check (it failed or was cleared).' });
  res.json({ transaction: { id: t.id, at: t.at, label: t.label, status: t.status, input: t.input }, data: r.data });
});

// DigiLocker: send the login link to the person on WhatsApp, look at progress, list shared documents again.
const mine = async (req, res) => {
  await db.read();
  const s = dgl.sessions().find(x => x.id === req.params.sid && x.vendorId === req.user.vendorRootId);
  if (!s) res.status(404).json({ error: 'Not found' });
  return s;
};
const view = s => ({ id: s.id, status: s.status, caseId: s.caseId, createdAt: s.createdAt, authorizationUrl: s.status === 'link_created' ? s.authorizationUrl : undefined, files: s.files || [], filesError: s.filesError || null, fetchedAt: s.fetchedAt || null });
router.get('/digilocker/:sid', async (req, res) => { const s = await mine(req, res); if (s) res.json(view(s)); });
router.post('/digilocker/:sid/fetch', async (req, res) => {
  const s = await mine(req, res); if (!s) return;
  if (s.status === 'link_created') return res.status(409).json({ error: 'The person has not finished DigiLocker yet.' });
  try { await dgl.fetchFiles(s); res.json(view(s)); } catch { res.status(502).json({ error: 'Could not get the document list yet. Try again in a minute.' }); }
});
router.post('/digilocker/:sid/send', async (req, res) => {
  const s = await mine(req, res); if (!s) return;
  const c = db.data.cases.find(x => x.id === s.caseId && x.vendorId === req.user.vendorRootId);
  if (!c) return res.status(404).json({ error: 'Case not found' });
  if (s.status !== 'link_created') return res.status(409).json({ error: 'This link was already used. Start DigiLocker again.' });
  try {
    const account = require('../services/wa-platform').forCase(c, db.data);
    const which = ['main', 'alt', 'both'].includes((req.body || {}).to) ? req.body.to : undefined;
    await require('../services/customer-message').sendText(c, `Please open this link to share your documents safely through DigiLocker (government service):\n${s.authorizationUrl}\n\nPraman by SatyaSakshi`, account, which);
    db.data.custody.push({ id: require('../db').uid('cust'), caseId: c.id, event: 'DigiLocker link sent to the person on WhatsApp', actor: req.user.email || 'vendor', timestamp: new Date().toISOString() });
    await db.write();
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: 'WhatsApp could not send it: ' + String(e.message).slice(0, 160) + ' (you can copy the link and send it yourself).' }); }
});

module.exports = router;
