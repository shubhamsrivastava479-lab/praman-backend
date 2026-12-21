const express = require('express');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');
const plans = require('../services/plans');
const monthKey = (d = new Date(), back = 0) => { const x = new Date(d.getTime() + 5.5 * 3600e3); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() - back); return x.toISOString().slice(0, 7); };

const router = express.Router();
router.use(requireAuth);

function requireSuperAdmin(req, res, next) {
  if (req.user.role !== 'super_admin') return res.status(403).json({ error: 'Super Admin access required' });
  next();
}
router.use(requireSuperAdmin);
router.use('/billing', require('./billing-admin'));


// "Request a demo" form of the website.
router.get('/demo-requests', async (req, res) => {
  await db.read();
  res.json((db.data.demoRequests || []).slice().reverse());
});
router.post('/demo-requests/:id', async (req, res) => {
  await db.read();
  const r = (db.data.demoRequests || []).find(x => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const { status, note } = req.body || {};
  if (status !== undefined) { if (!['new', 'contacted', 'demo_done', 'closed'].includes(status)) return res.status(400).json({ error: 'Bad status' }); r.status = status; }
  if (note !== undefined) r.note = String(note).slice(0, 500);
  await db.write();
  res.json(r);
});

// List every vendor company with quick stats, for the Super Admin overview.
router.get('/vendors', async (req, res) => {
  await db.read();
  const vendors = db.data.users.filter(u => u.role === 'vendor_admin');
  const result = vendors.map(v => ({
    id: v.id,
    email: v.email,
    vendorName: v.vendorName,
    approved: v.approved !== false,
    status: v.approved !== false ? 'approved' : (v.status || 'pending'),
    profile: v.profile || null,
    signupMethod: v.signupMethod || 'password',
    createdAt: v.createdAt,
    caseCount: db.data.cases.filter(c => c.vendorId === v.id).length,
    agentCount: db.data.users.filter(u => u.role === 'agent' && u.parentVendorId === v.id).length,
    whatsappConnected: !!require('../services/wa-platform').account(db.data),
    services: Array.isArray(v.services) ? v.services : null, // null = all (older account, not set yet)
    servicePrices: v.servicePrices || {},
    retentionDays: v.retentionDays || null,
    requestedServices: v.requestedServices || null,
    usage: { thisMonth: { month: monthKey(), cases: plans.usage(db.data, v.id, monthKey()) }, lastMonth: { month: monthKey(new Date(), 1), cases: plans.usage(db.data, v.id, monthKey(new Date(), 1)) } }
  }));
  res.json(result);
});

// Service catalog (what can be sold).
router.get('/services', (req, res) => {
  res.json(plans.ALL.map(k => ({ key: k, ...plans.SERVICES[k] })));
});

// Which services a vendor has bought, and the price per case for each.
router.post('/vendors/:id/plan', async (req, res) => {
  await db.read();
  const v = db.data.users.find(u => u.id === req.params.id && u.role === 'vendor_admin');
  if (!v) return res.status(404).json({ error: 'Vendor not found' });
  const services = [...new Set((req.body.services || []).filter(s => plans.SERVICES[s]))];
  const prices = {};
  for (const [k, val] of Object.entries(req.body.prices || {})) {
    if (!plans.SERVICES[k] || val === '' || val == null) continue;
    const n = Number(val);
    if (!isFinite(n) || n < 0 || n > 1e6) return res.status(400).json({ error: `Price for ${plans.SERVICES[k].short} is not valid.` });
    prices[k] = Math.round(n * 100) / 100;
  }
  const rd = req.body.retentionDays;
  if (rd !== undefined) {
    if (rd === '' || rd === null || Number(rd) === 0) v.retentionDays = null;
    else if (!isFinite(Number(rd)) || Number(rd) < 30 || Number(rd) > 3650) return res.status(400).json({ error: 'Keep-files period must be between 30 and 3650 days (or empty to keep forever).' });
    else v.retentionDays = Math.round(Number(rd));
  }
  v.services = services;
  v.servicePrices = prices;
  v.planUpdatedAt = new Date().toISOString();
  require('../services/audit').log(req.user, 'plan_changed', services.join(','), v.id);
  await db.write();
  res.json({ ok: true, services, servicePrices: prices });
});

router.post('/vendors/:id/approve', async (req, res) => {
  await db.read();
  const v = db.data.users.find(u => u.id === req.params.id && u.role === 'vendor_admin');
  if (!v) return res.status(404).json({ error: 'Vendor not found' });
  const wasPending = v.approved === false && v.status !== 'suspended';
  require('../services/self-serve').onApproved(db.data, v);   // services as asked, wallet billing, welcome credit: the firm can pay and start at once
  require('../services/audit').log(req.user, 'vendor_approved', v.vendorName, v.id);
  await db.write();
  const mailed = wasPending ? await require('../services/self-serve').tellApproved(v) : false;
  res.json({ ok: true, emailed: !!mailed });
});

router.post('/vendors/:id/suspend', async (req, res) => {
  await db.read();
  const v = db.data.users.find(u => u.id === req.params.id && u.role === 'vendor_admin');
  if (!v) return res.status(404).json({ error: 'Vendor not found' });
  v.approved = false;
  v.status = 'suspended';
  v.tokensValidFrom = new Date().toISOString();   // people already logged in are signed out
  require('../services/audit').log(req.user, 'vendor_suspended', v.vendorName, v.id);
  await db.write();
  res.json({ ok: true });
});

// ---------- Platform settings (Gemini / Gridlines keys) ----------
// Returned masked (never the full key) — Super Admin can see a key is set
// and its last few characters, but re-enters the full value to change it.

function mask(key) {
  if (!key) return null;
  return key.length <= 6 ? '••••' : `••••${key.slice(-4)}`;
}

router.get('/settings', async (req, res) => {
  await db.read();
  const s = db.data.platformSettings || {};
  res.json({
    geminiApiKey: mask(s.geminiApiKey || process.env.GEMINI_API_KEY),
    anthropicApiKey: mask(s.anthropicApiKey || process.env.ANTHROPIC_API_KEY),
    anthropicSource: s.anthropicApiKey ? 'dashboard' : (process.env.ANTHROPIC_API_KEY ? 'env' : 'not set'),
    aiVoice: s.aiVoice || process.env.AI_VOICE || 'gemini',
    geminiSource: s.geminiApiKey ? 'dashboard' : (process.env.GEMINI_API_KEY ? 'env' : 'not set'),
    gridlinesApiKey: mask(s.gridlinesApiKey || process.env.GRIDLINES_API_KEY),
    gridlinesSource: s.gridlinesApiKey ? 'dashboard' : (process.env.GRIDLINES_API_KEY ? 'env' : 'not set'),
    gridlinesAuthType: s.gridlinesAuthType || process.env.GRIDLINES_AUTH_TYPE || 'API-Key',
    // Object storage (S3/R2/B2) — when unset, evidence/recordings save to
    // local disk, which most hosts wipe on redeploy/restart.
    s3Endpoint: s.s3Endpoint || process.env.S3_ENDPOINT || null,
    s3Bucket: s.s3Bucket || process.env.S3_BUCKET || null,
    s3AccessKeyId: mask(s.s3AccessKeyId || process.env.S3_ACCESS_KEY_ID),
    s3Region: s.s3Region || process.env.S3_REGION || 'auto',
    s3PublicBaseUrl: s.s3PublicBaseUrl || process.env.S3_PUBLIC_BASE_URL || null,
    storageSource: s.s3Endpoint ? 'dashboard' : (process.env.S3_ENDPOINT ? 'env' : 'local disk (not configured)'),
    // TURN relay for live video calls on mobile networks
    cfTurnKeyId: s.cfTurnKeyId || process.env.CF_TURN_KEY_ID || null,
    cfTurnApiToken: mask(s.cfTurnApiToken || process.env.CF_TURN_API_TOKEN),
    turnUrl: s.turnUrl || process.env.TURN_URL || null,
    turnUsername: s.turnUsername || process.env.TURN_USERNAME || null,
    turnCredential: mask(s.turnCredential || process.env.TURN_CREDENTIAL),
    turnSource: s.cfTurnKeyId ? 'Cloudflare (dashboard)' : s.turnUrl ? 'custom (dashboard)' : (process.env.CF_TURN_KEY_ID || process.env.TURN_URL) ? 'env' : 'not set — STUN only'
  });
});

router.post('/settings', async (req, res) => {
  const {
    geminiApiKey, anthropicApiKey, gridlinesApiKey, gridlinesAuthType,
    s3Endpoint, s3Bucket, s3AccessKeyId, s3SecretAccessKey, s3Region, s3PublicBaseUrl,
    cfTurnKeyId, cfTurnApiToken, turnUrl, turnUsername, turnCredential, aiVoice
  } = req.body;
  await db.read();
  db.data.platformSettings = db.data.platformSettings || {};
  const s = db.data.platformSettings;
  if (geminiApiKey) s.geminiApiKey = geminiApiKey;
  if (anthropicApiKey) s.anthropicApiKey = String(anthropicApiKey).trim();
  if (aiVoice === 'gemini' || aiVoice === 'phone') s.aiVoice = aiVoice;
  if (gridlinesApiKey) s.gridlinesApiKey = gridlinesApiKey;
  if (gridlinesAuthType) s.gridlinesAuthType = gridlinesAuthType;
  if (s3Endpoint) s.s3Endpoint = s3Endpoint;
  if (s3Bucket) s.s3Bucket = s3Bucket;
  if (s3AccessKeyId) s.s3AccessKeyId = s3AccessKeyId;
  if (s3SecretAccessKey) s.s3SecretAccessKey = s3SecretAccessKey;
  if (s3Region) s.s3Region = s3Region;
  if (s3PublicBaseUrl) s.s3PublicBaseUrl = s3PublicBaseUrl;
  if (cfTurnKeyId !== undefined) s.cfTurnKeyId = String(cfTurnKeyId || '').trim() || undefined;
  if (cfTurnApiToken) s.cfTurnApiToken = String(cfTurnApiToken).trim();
  if (turnUrl !== undefined) s.turnUrl = String(turnUrl || '').trim() || undefined;
  if (turnUsername !== undefined) s.turnUsername = String(turnUsername || '').trim() || undefined;
  if (turnCredential) s.turnCredential = String(turnCredential).trim();
  await db.write();
  res.json({ ok: true });
});

// ---------- Platform-wide analytics ----------
router.get('/analytics', async (req, res) => {
  await db.read();
  const vendors = db.data.users.filter(u => u.role === 'vendor_admin');
  const agents = db.data.users.filter(u => u.role === 'agent');
  const cases = db.data.cases;
  const evidence = db.data.evidence;
  const custody = db.data.custody;
  const storage = require('../services/storage');

  const byStatus = {};
  const byType = {};
  for (const c of cases) {
    byStatus[c.status] = (byStatus[c.status] || 0) + 1;
    byType[c.caseType || 'claim_investigation'] = (byType[c.caseType || 'claim_investigation'] || 0) + 1;
  }

  const trend = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    trend.push({ date: key, count: cases.filter(c => c.createdAt?.slice(0, 10) === key).length });
  }

  const topVendors = vendors
    .map(v => ({ vendorName: v.vendorName, caseCount: cases.filter(c => c.vendorId === v.id).length }))
    .sort((a, b) => b.caseCount - a.caseCount)
    .slice(0, 5);

  const fs = require('fs');
  const path = require('path');
  let localDiskMB = 0;
  try {
    const files = fs.readdirSync(storage.mediaDir);
    localDiskMB = +(files.reduce((sum, f) => sum + fs.statSync(path.join(storage.mediaDir, f)).size, 0) / (1024 * 1024)).toFixed(1);
  } catch { /* dir may not exist yet */ }

  res.json({
    vendors: { total: vendors.length, approved: vendors.filter(v => v.approved !== false).length, pending: vendors.filter(v => v.approved === false).length },
    agentCount: agents.length,
    cases: { total: cases.length, byStatus, byType },
    evidenceCollected: evidence.length,
    callsCount: custody.filter(x => x.event.includes('Screen share started')).length,
    kycChecksCount: custody.filter(x => x.actor === 'kyc_check' || x.actor === 'participant').length,
    recordingsCount: evidence.filter(e => e.type === 'call_recording').length,
    storage: { usingCloud: await storage.isS3Configured(), localDiskMB },
    trend7Days: trend,
    topVendors,
    aiUsage: require('../services/usage').summary(30),
    aiCallsByFirm: vendors.map(v => ({ vendorName: v.vendorName, aiCalls: cases.filter(c => c.vendorId === v.id && c.aiCall && c.aiCall.status === 'completed').length })).filter(x => x.aiCalls).sort((a, b) => b.aiCalls - a.aiCalls).slice(0, 10)
  });
});

// ---------- AI cost ----------
router.get('/ai-cost', async (req, res) => {
  await db.read();
  const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 30));
  res.json(require('../services/usage').summary(days));
});
router.put('/ai-prices', async (req, res) => {
  await db.read();
  const prices = require('../services/usage').setPrices((req.body || {}).prices);
  await db.write();
  require('../services/audit').log(req.user, 'ai_prices_set', Object.keys(prices).join(', '), null);
  res.json({ ok: true, prices });
});

// ---------- Backups (daily, automatic) ----------
router.get('/backups', async (req, res) => {
  await db.read();
  res.json({ items: (db.data.backupLog || []).slice().reverse().map(({ id, name, at, bytes, counts, label, verifiedAt }) => ({ id, name, at, bytes, counts, label, verifiedAt })), cloud: await require('../services/storage').isS3Configured() });
});
router.post('/backups/run', async (req, res) => {
  try { const e = await require('../services/backup').run({ label: 'daily' }); require('../services/audit').log(req.user, 'backup_run', e.name, null); res.json({ ok: true, id: e.id }); }
  catch (e) { res.status(500).json({ error: 'The backup failed: ' + String(e.message).slice(0, 200) }); }
});
router.post('/backups/:id/verify', async (req, res) => {
  await db.read();
  const e = (db.data.backupLog || []).find(b => b.id === req.params.id);
  if (!e) return res.status(404).json({ error: 'Backup not found' });
  try { res.json(await require('../services/backup').verify(e)); }
  catch (err) { res.status(422).json({ error: 'This backup could not be verified: ' + String(err.message).slice(0, 200) }); }
});
// Replaces ALL current data with the backup. Needs the word RESTORE typed in. A safety backup of the current data is made first.
router.post('/backups/:id/restore', async (req, res) => {
  if (!req.body || req.body.confirm !== 'RESTORE') return res.status(400).json({ error: 'Type RESTORE to confirm.' });
  await db.read();
  const e = (db.data.backupLog || []).find(b => b.id === req.params.id);
  if (!e) return res.status(404).json({ error: 'Backup not found' });
  try { const r = await require('../services/backup').restore(e); require('../services/audit').log(req.user, 'backup_restored', e.name, null); res.json({ ok: true, ...r }); }
  catch (err) { res.status(500).json({ error: 'Restore failed: ' + String(err.message).slice(0, 200) }); }
});

// "Test" buttons: check the storage and Gemini keys right after saving them.
const errText = e => String((e && e.message) || e).replace(/key=[^&\s]+/gi, 'key=…').replace(/\s+/g, ' ').slice(0, 400);
router.post('/test-storage', async (req, res) => {
  const storage = require('../services/storage');
  if (!(await storage.isS3Configured())) return res.json({ ok: false, error: 'Cloud storage is not set. Fill in the Storage settings and save first.' });
  try {
    const url = await storage.saveFile(Buffer.from('Praman storage test ' + new Date().toISOString()), 'healthcheck/storage-test.txt', 'text/plain');
    const signed = await storage.signedUrl(url);
    const r = await fetch(signed);
    if (!r.ok) return res.json({ ok: false, error: `File was uploaded but could not be read back (HTTP ${r.status}).` });
    res.json({ ok: true, message: 'Upload and download both work.' });
  } catch (e) {
    const m = errText(e);
    let hint = '';
    if (/SignatureDoesNotMatch|InvalidAccessKeyId|Unauthorized|403/i.test(m)) hint = 'Access was refused. Check three things: the Bucket name (the bucket\'s own name from Cloudflare R2, NOT the Account ID), the Access Key ID, and the Secret Access Key (64 characters — copy it again fully).';
    else if (/NoSuchBucket|404/i.test(m)) hint = 'Bucket name is wrong. Use the bucket\'s name from Cloudflare R2 (not the Account ID).';
    else if (/ENOTFOUND|getaddrinfo|Invalid URL/i.test(m)) hint = 'Endpoint is wrong. It should look like https://<account-id>.r2.cloudflarestorage.com';
    res.json({ ok: false, error: m, hint });
  }
});
// Sends a test email, and says plainly why it failed if it did.
router.post('/test-email', async (req, res) => {
  const n = require('../services/notifications');
  const to = String((req.body || {}).to || req.user.email || '').trim();
  const mode = process.env.BREVO_API_KEY ? 'Brevo (API key)' : process.env.SMTP_URL ? 'SMTP' : 'none';
  const r = await n.sendMailDetailed(to, 'Praman test email', 'This is a test email from Praman. If you can read it, email codes will reach people.');
  const e = r.error || '';
  const hint = r.ok ? 'Sent to ' + to + '. Check the inbox and the spam folder.'
    : mode === 'none' ? 'Add BREVO_API_KEY on Render (Environment), save and deploy.'
    : /401|unauthor|key/i.test(e) ? 'Brevo did not accept the API key. Make a new one in Brevo (SMTP & API > API Keys) and paste it again, with no spaces.'
    : /sender|400|not valid|verified|domain/i.test(e) ? 'The sender in MAIL_FROM is not verified in Brevo. Verify that sender (or domain) in Brevo > Senders, Domains & Dedicated IPs, and use the same address in MAIL_FROM.'
    : /ENOTFOUND|ECONN|ETIMEDOUT|fetch failed/i.test(e) ? 'The server could not reach the email service. Try again in a minute.'
    : 'See the error above.';
  res.json({ ok: r.ok, mode, from: process.env.MAIL_FROM || '(not set)', error: e.slice(0, 300), hint });
});

router.post('/test-claude', async (req, res) => {
  const claude = require('../services/claude');
  if (!(await claude.available())) return res.json({ ok: false, error: 'No Claude key is saved yet.' });
  try { const r = await claude.generate({ contents: [{ parts: [{ text: 'Translate to Hindi: Please tell me your full name.' }] }] }, { light: true, timeoutMs: 25000 }); res.json({ ok: true, sample: r.candidates[0].content.parts[0].text.slice(0, 80), model: r._model }); }
  catch (e) { res.json({ ok: false, error: String(e.message).replace(/sk-ant-[\w-]+/g, '***').slice(0, 300) }); }
});
router.post('/test-gemini', async (req, res) => {
  const gemini = require('../services/gemini');
  const out = {};
  try { out.text = { ok: true, sample: (await gemini.translateText('Please tell me your full name.', 'Hindi')).slice(0, 80) }; }
  catch (e) { out.text = { ok: false, error: errText(e) }; }
  try { const v = await gemini.generateSpeech('Hello'); out.voice = { ok: !!v.base64Audio }; }
  catch (e) { out.voice = { ok: false, error: errText(e) }; }
  const all = [out.text.error, out.voice.error].filter(Boolean).join(' ');
  out.hint = /429|quota|RESOURCE_EXHAUSTED/i.test(all) ? 'Quota exceeded: enable billing for this API key in Google AI Studio (aistudio.google.com → API keys → set up billing), then test again.'
    : /API key not valid|API_KEY_INVALID|PERMISSION_DENIED|403/i.test(all) ? 'The Gemini API key is not valid. Create a new key in Google AI Studio and save it here.'
    : /503|overloaded|high demand/i.test(all) ? 'Gemini is busy right now. Try again in a few minutes.' : '';
  out.ok = out.text.ok && out.voice.ok;
  res.json(out);
});

// ---- Gridlines checks: one key per check, paths, and every call that was made ----
router.get('/gridlines', async (req, res) => {
  await db.read();
  const gl = require('../services/gridlines'), mine = (db.data.platformSettings || {}).gridlinesApis || {};
  const mask = k => k ? '••••' + String(k).slice(-4) : '';
  res.json({ authType: (db.data.platformSettings || {}).gridlinesAuthType || process.env.GRIDLINES_AUTH_TYPE || 'API-Key',
    apis: Object.entries(gl.APIS).map(([id, a]) => { const k = gl.keyOf(id), c = gl.configOf(id);
      return { id, label: a.label, confirmed: c.confirmed, keySet: !!k.key, keySource: k.source, keyMask: mask(k.key), path: c.path, defaultPath: a.path,
        body: JSON.stringify(c.body), customised: !!(mine[id] && (mine[id].path || mine[id].body)),
        needsConsent: !!a.needsConsent, inputs: a.inputs.map(i => ({ key: i.key, label: i.label, required: !!i.required, hint: i.hint || '' })),
        last: (() => { const t = (db.data.apiTransactions || []).filter(x => x.api === id && x.status !== 'started').slice(-1)[0]; return t ? { at: t.at, status: t.status, error: t.error || '' } : null; })() }; }) });
});
router.put('/gridlines', async (req, res) => {
  await db.read();
  const gl = require('../services/gridlines'), ps = (db.data.platformSettings ||= {}), b = req.body || {};
  ps.gridlinesKeys ||= {}; ps.gridlinesApis ||= {};
  if (typeof b.authType === 'string') ps.gridlinesAuthType = b.authType.trim().slice(0, 40) || undefined;
  for (const [id, v] of Object.entries(b.apis || {})) {
    if (!gl.APIS[id] || !v) continue;
    if (typeof v.key === 'string') { const k = v.key.trim(); if (k === '-') delete ps.gridlinesKeys[id]; else if (k) ps.gridlinesKeys[id] = k.slice(0, 300); }
    if (typeof v.path === 'string') {
      const p = v.path.trim();
      if (p && !/^\/[A-Za-z0-9_\-\/.]+$/.test(p)) return res.status(400).json({ error: gl.APIS[id].label + ': path must look like /xyz-api/fetch' });
      (ps.gridlinesApis[id] ||= {}).path = p || undefined;
    }
    if (typeof v.body === 'string') {
      const t = v.body.trim();
      if (t) { try { const o = JSON.parse(t); if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0; } catch { return res.status(400).json({ error: gl.APIS[id].label + ': request body must be a JSON object' }); } }
      (ps.gridlinesApis[id] ||= {}).body = t || undefined;
    }
  }
  await db.write();
  res.json({ ok: true });
});
router.post('/gridlines/:id/probe', async (req, res) => {
  await db.read();
  try { res.json(await require('../services/gridlines').probe(req.params.id)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
// A real lookup with details the Super Admin types (it is logged like any call; no firm wallet is charged).
router.post('/gridlines/:id/test', async (req, res) => {
  const gl = require('../services/gridlines');
  if (!gl.APIS[req.params.id]) return res.status(404).json({ error: 'Unknown check.' });
  try {
    const { txn, result } = await gl.call({ api: req.params.id, input: (req.body || {}).input, user: req.user, vendorId: 'platform_test', consent: (req.body || {}).consent === true });
    res.json({ ok: true, ms: txn.ms, transactionId: txn.id, data: result.data });
  } catch (e) {
    const t = e.txn || ((db.data.apiTransactions || []).slice(-1)[0] || {});
    res.status(400).json({ ok: false, code: e.code, error: (t && t.error) || e.message, httpStatus: t && t.httpStatus });
  }
});
router.get('/gridlines/transactions', async (req, res) => {
  await db.read();
  const q = req.query || {}, firms = new Map((db.data.users || []).filter(u => u.role === 'vendor_admin').map(u => [u.id, u.vendorName || u.email]));
  let list = db.data.apiTransactions || [];
  const stats = {}; for (const t of list) { const s = (stats[t.api] ||= { total: 0, success: 0, failed: 0 }); s.total++; if (t.status === 'success') s.success++; else if (t.status !== 'started') s.failed++; }
  if (q.api) list = list.filter(t => t.api === q.api);
  if (q.status) list = list.filter(t => t.status === q.status);
  if (q.vendorId) list = list.filter(t => t.vendorId === q.vendorId);
  res.json({ stats, transactions: list.slice(-Math.min(+q.limit || 200, 1000)).reverse().map(t => ({ ...t, firm: t.vendorId === 'platform_test' ? 'Super Admin test' : (firms.get(t.vendorId) || t.vendorId) })) });
});
router.get('/gridlines/transactions/:id/result', async (req, res) => {
  await db.read();
  const r = (db.data.apiResults || []).find(x => x.txnId === req.params.id);
  if (!r) return res.status(404).json({ error: 'No stored data for this call.' });
  res.json(r);
});

// ---- SatyaSakshi Praman consumer app (B2C) ----
router.get('/b2c', async (req, res) => {
  await db.read();
  const b2c = require('../services/b2c'), st = b2c.settings(), h = db.data.users.find(u => u.id === b2c.HOUSE_ID);
  const mask = k => k ? '••••' + String(k).slice(-4) : '';
  const orders = (db.data.b2cOrders || []).slice(-100).reverse().map(o => {
    const c = (db.data.consumers || []).find(x => x.id === o.consumerId) || {};
    return { ref: o.ref, at: o.createdAt, package: o.packageName, status: o.status, price: o.price, buyer: (c.name || '') + ' ' + (c.mobile ? '••••' + c.mobile.slice(-4) : ''), subject: o.subject ? o.subject.name : (o.input && o.input.vehicleNumber) || '', caseId: o.caseId || null, test: !!o.testOrder };
  });
  res.json({ testMode: st.testMode, gstPercent: st.gstPercent, prices: st.prices, enabled: st.enabled, whatsappAccountId: st.whatsappAccountId, otpTemplate: st.otpTemplate,
    razorpayKeyId: st.razorpayKeyId, razorpaySecretSet: !!st.razorpayKeySecret, razorpaySecretMask: mask(st.razorpayKeySecret), webhookSecretSet: !!st.razorpayWebhookSecret,
    houseEmail: h ? h.email : '', houseLoginSet: !!(h && h.passwordHash), packages: b2c.catalogue(),
    whatsappAccounts: (db.data.whatsappAccounts || []).map(a => ({ id: a.id, label: (a.displayPhoneNumber || a.phoneNumberId || a.id) + ' · ' + ((db.data.users.find(u => u.id === a.vendorId) || {}).vendorName || '') })),
    consumers: (db.data.consumers || []).length, orders });
});
// The one WhatsApp number all messages go out from (Praman by SatyaSakshi).
router.get('/whatsapp-number', async (req, res) => {
  await db.read();
  const a = require('../services/wa-platform').account(db.data);
  res.json({ connected: !!a, displayPhoneNumber: a && a.displayPhoneNumber, verifiedName: a && a.verifiedName, phoneNumberId: a && a.phoneNumberId, appSecretSet: !!((a && a.appSecret) || process.env.WHATSAPP_APP_SECRET),
    webhookUrl: '/webhooks/whatsapp/webhook' });
});
router.get('/marketing', async (req, res) => { await db.read(); res.json(require('../services/marketing').settings()); });
router.put('/marketing', async (req, res) => {
  await db.read();
  const r = require('../services/marketing').validate(req.body);
  if (r.error) return res.status(400).json({ error: r.error });
  (db.data.platformSettings ||= {}).marketing = r.value;
  require('../services/audit').log(req.user, 'marketing_settings', JSON.stringify(r.value));
  await db.write();
  res.json(r.value);
});
router.get('/self-serve', async (req, res) => { await db.read(); res.json(require('../services/self-serve').settings()); });
router.put('/self-serve', async (req, res) => {
  await db.read();
  const b = req.body || {}, n = (v, d) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : d);
  const cur = require('../services/self-serve').settings();
  const next = { autoApprove: b.autoApprove === true, welcomeCredit: Math.min(100000, Math.max(0, n(b.welcomeCredit, cur.welcomeCredit))), minTopup: Math.min(100000, Math.max(1, n(b.minTopup, cur.minTopup))), maxTopup: Math.min(1000000, Math.max(1, n(b.maxTopup, cur.maxTopup))) };
  if (next.maxTopup < next.minTopup) return res.status(400).json({ error: 'Maximum must be more than minimum.' });
  (db.data.platformSettings ||= {}).selfServe = next;
  require('../services/audit').log(req.user, 'self_serve_settings', JSON.stringify(next));
  await db.write();
  res.json(next);
});
router.put('/whatsapp-number', async (req, res) => {
  const { token, phoneNumberId, appSecret } = req.body || {};
  if (!token || !phoneNumberId) return res.status(400).json({ error: 'Access token and Phone Number ID are required.' });
  const wa = require('../services/whatsapp'), plat = require('../services/wa-platform');
  let info;
  try { info = await wa.verifyCredentials({ token: String(token).trim(), phoneNumberId: String(phoneNumberId).trim() }); }
  catch (e) { return res.status(400).json({ error: 'Could not verify with Meta: ' + e.message }); }
  await db.read();
  const list = (db.data.whatsappAccounts ||= []);
  let a = list.find(x => x.phoneNumberId === String(phoneNumberId).trim());
  if (!a) { a = { id: require('../db').uid('wa'), connectedAt: new Date().toISOString() }; list.push(a); }
  Object.assign(a, { vendorId: plat.PLATFORM_VENDOR, token: String(token).trim(), phoneNumberId: String(phoneNumberId).trim(), displayPhoneNumber: info.display_phone_number, verifiedName: info.verified_name });
  if (appSecret && String(appSecret).trim()) a.appSecret = String(appSecret).trim();
  const ps = (db.data.platformSettings ||= {}); ps.whatsappAccountId = a.id; (ps.b2c ||= {}).whatsappAccountId = a.id;
  // older cases that pointed to a vendor's own number now use the Praman number too
  for (const c of db.data.cases || []) if (c.whatsappAccountId !== a.id) c.whatsappAccountId = a.id;
  await db.write();
  res.json({ ok: true, displayPhoneNumber: a.displayPhoneNumber, verifiedName: a.verifiedName });
});
router.put('/b2c', async (req, res) => {
  await db.read();
  const b = req.body || {}, b2c = require('../services/b2c'), ps = (db.data.platformSettings ||= {}), s = (ps.b2c ||= {});
  const { PACKAGES } = require('../services/b2c-packages');
  if (b.testMode !== undefined) s.testMode = !!b.testMode;
  if (b.gstPercent !== undefined) { const g = Number(b.gstPercent); if (!(g >= 0 && g <= 28)) return res.status(400).json({ error: 'GST must be between 0 and 28.' }); s.gstPercent = g; }
  if (b.prices) { s.prices ||= {}; for (const [k, v] of Object.entries(b.prices)) if (PACKAGES[k]) { const n = Number(v); if (!(n >= 0 && n <= 100000)) return res.status(400).json({ error: 'Price must be between 0 and 1,00,000.' }); s.prices[k] = Math.round(n * 100) / 100; } }
  if (b.enabled) { s.enabled ||= {}; for (const [k, v] of Object.entries(b.enabled)) if (PACKAGES[k]) s.enabled[k] = !!v; }
  if (b.whatsappAccountId !== undefined) s.whatsappAccountId = (db.data.whatsappAccounts || []).some(a => a.id === b.whatsappAccountId) ? b.whatsappAccountId : null;
  if (typeof b.otpTemplate === 'string') s.otpTemplate = b.otpTemplate.replace(/[^a-z0-9_]/gi, '').slice(0, 80) || undefined;
  if (typeof b.razorpayKeyId === 'string') s.razorpayKeyId = b.razorpayKeyId.trim().slice(0, 80) || undefined;
  if (typeof b.razorpayKeySecret === 'string' && b.razorpayKeySecret.trim()) s.razorpayKeySecret = b.razorpayKeySecret.trim() === '-' ? undefined : b.razorpayKeySecret.trim().slice(0, 120);
  if (typeof b.razorpayWebhookSecret === 'string' && b.razorpayWebhookSecret.trim()) s.razorpayWebhookSecret = b.razorpayWebhookSecret.trim() === '-' ? undefined : b.razorpayWebhookSecret.trim().slice(0, 120);
  if (b.houseEmail || b.housePassword) {
    const h = b2c.house();
    if (b.houseEmail) {
      const e = String(b.houseEmail).trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(e)) return res.status(400).json({ error: 'Enter a valid email for the team login.' });
      if (db.data.users.some(u => u.id !== h.id && String(u.email || '').toLowerCase() === e)) return res.status(409).json({ error: 'That email is already used by another login.' });
      h.email = e;
    }
    if (b.housePassword) {
      if (String(b.housePassword).length < 8) return res.status(400).json({ error: 'Password must have at least 8 characters.' });
      h.passwordHash = await require('../services/auth').hashPassword(String(b.housePassword));
    }
  }
  await db.write();
  res.json({ ok: true });
});

// Storage status + a full backup download (JSON) for the Super Admin.
router.get('/system', async (req, res) => {
  const counts = {};
  for (const [k, v] of Object.entries(db.data)) if (Array.isArray(v)) counts[k] = v.length;
  const { checkIntegrity } = require('../services/integrity');
  res.json({
    database: db.mode === 'postgres' ? 'PostgreSQL (Supabase)' : 'Local file — data is lost on every deploy. Set DATABASE_URL.',
    persistent: db.mode === 'postgres', counts,
    lastSaveError: db.lastWriteError || null, lastSavedAt: db.lastWriteAt || null,
    integrity: checkIntegrity(db.data),
    mirror: db.mode === 'postgres' ? { lastCopy: require('../services/mirror').state.last, error: require('../services/mirror').state.error } : null
  });
});
router.get('/backup', async (req, res) => {
  await db.read();
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  // Passwords, two-step secrets, API keys and case links are removed from this download, so a copy
  // on someone's laptop can never be used to log in or to open cases.
  require('../services/audit').log(req.user, 'data_export', 'Data export downloaded (keys and passwords removed)');
  await db.write().catch(() => {});
  res.set('Content-Disposition', `attachment; filename="praman-export-${stamp}.json"`);
  res.json(require('../services/backup').safeExport());
});

// ---------- System health, error log, retention ----------
router.get('/health', async (req, res) => {
  const errlog = require('../services/errlog');
  const scheduler = require('../services/scheduler');
  const followup = require('../services/followup');
  const storage = require('../services/storage');
  const { getSetting } = require('../services/platform-settings');
  await db.read();
  const now = new Date();
  const firmOf = new Map(db.data.users.map(u => [u.id, u]));
  let open = 0, overdue = 0;
  for (const c of db.data.cases) {
    if (!followup.isOpen(c)) continue;
    open++;
    if (followup.timeState(c, followup.settingsOf(firmOf.get(c.vendorId)), now) === 'overdue') overdue++;
  }
  const wh = db.data.webhookDeliveries || [];
  const mem = process.memoryUsage();
  res.json({
    time: now.toISOString(),
    uptimeMinutes: Math.round(process.uptime() / 60),
    memoryMb: Math.round(mem.rss / 1048576),
    memoryDetail: {
      heapMb: Math.round(mem.heapUsed / 1048576), externalMb: Math.round((mem.external + (mem.arrayBuffers || 0)) / 1048576),
      // size of all saved records as text (the data kept in memory is of about this size)
      dataMb: db.store && db.store.snap ? Math.round([...db.store.snap.values()].reduce((a, m) => a + (parseInt(m, 10) || 0), 0) / 1048576) : null,
      biggest: Object.entries(db.data).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]).slice(0, 4)
    },
    database: { mode: db.mode, persistent: db.mode === 'postgres', lastSavedAt: db.lastWriteAt || null, lastSaveError: db.lastWriteError || null },
    records: Object.fromEntries(Object.entries(db.data).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.length])),
    cases: { open, overdue },
    keys: {
      gemini: !!(await getSetting('geminiApiKey', 'GEMINI_API_KEY')),
      claude: !!(await getSetting('anthropicApiKey', 'ANTHROPIC_API_KEY')),
      gridlines: !!(await getSetting('gridlinesApiKey', 'GRIDLINES_API_KEY')),
      storage: await storage.isS3Configured(),
      publicBaseUrl: !!process.env.PUBLIC_BASE_URL && !/your-deployed/i.test(process.env.PUBLIC_BASE_URL),
      alertWebhook: !!process.env.ALERT_WEBHOOK_URL,
      email: !!require('../services/notifications').transport(),
      loginOtp: require('../services/login-otp').enabled(),
      loginOtpOff: String(process.env.LOGIN_OTP || '').toLowerCase() === 'off'
    },
    webhooks: { pending: wh.filter(d => d.status === 'pending').length, failed: wh.filter(d => d.status === 'failed').length },
    jobs: scheduler.status,
    errors24h: errlog.recent(24).reduce((n, e) => n + e.count, 0)
  });
});

router.get('/errors', (req, res) => {
  res.json((db.data.errorLog || []).slice(-100).reverse().map(({ key, ...e }) => e));
});
router.delete('/errors', async (req, res) => {
  db.data.errorLog = [];
  await db.write();
  res.json({ ok: true });
});

// Data retention: preview (dryRun) or run the clean-up now.
router.post('/retention/run', async (req, res) => {
  const retention = require('../services/retention');
  await db.read();
  try { res.json(await retention.run({ dryRun: req.body.dryRun !== false })); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
