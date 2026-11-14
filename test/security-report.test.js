require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, server } = require('../src/server');
const { db } = require('../src/db');
const { signToken, hashPassword } = require('../src/services/auth');
const { cleanHtml } = require('../src/services/sanitize');
const wa = require('../src/services/whatsapp');

let base, adm, other;
const call = async (method, path, tok, body) => {
  const r = await fetch(base + path, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

test.before(async () => {
  await start(0); base = `http://127.0.0.1:${server.address().port}`;
  const d = db.data;
  d.users.push({ id: 'sf1', email: 'a@sf1.test', vendorName: 'Firm One', role: 'vendor_admin', approved: true, passwordHash: await hashPassword('pw123456') },
    { id: 'sf2', email: 'b@sf2.test', vendorName: 'Firm Two', role: 'vendor_admin', approved: true, passwordHash: 'x' },
    { id: 'sag', email: 'agent@sf1.test', vendorName: 'Firm One', role: 'agent', parentVendorId: 'sf1', passwordHash: 'x' });
  d.cases.push({ id: 'sc1', vendorId: 'sf1', caseType: 'claim_investigation', caseRef: 'PR-S1', claimNo: 'CLM1', insuredName: 'Ravi', whatsappNumber: '919811112222', status: 'in_progress', createdAt: new Date().toISOString(), shareToken: 'share_s1_token_long_enough' },
    { id: 'sc2', vendorId: 'sf2', caseType: 'claim_investigation', caseRef: 'PR-S2', claimNo: 'CLM2', insuredName: 'Other', whatsappNumber: '919833334444', status: 'in_progress', createdAt: new Date().toISOString() });
  d.evidence.push({ id: 'sev1', caseId: 'sc1', vendorId: 'sf1', type: 'text', source: 'whatsapp', sender: '919811112222', caption: 'hello', receivedAt: new Date().toISOString() },
    { id: 'sev2', caseId: 'sc2', vendorId: 'sf2', type: 'text', source: 'whatsapp', caption: 'namaste', receivedAt: new Date().toISOString() });
  d.transcripts.push({ id: 'st1', caseId: 'sc1', source: 'live_call', speaker: 'agent', original: 'Kab hua?', english: 'When did it happen?', language: 'Hindi', timestamp: '2026-11-01T10:00:00Z' },
    { id: 'st2', caseId: 'sc1', source: 'live_call', speaker: '919811112222', original: 'Kal', english: 'Yesterday', language: 'Hindi', timestamp: '2026-11-01T10:00:05Z' });
  d.custody.push({ id: 'scu1', caseId: 'sc1', event: 'Participant location captured: 26.1, 80.9 (±20m) from IP 49.36.12.7', actor: 'participant', timestamp: '2026-11-01T09:00:00Z' });
  d.reports.push({ id: 'sr1', caseId: 'sc1', html: '<h2>Finding</h2><p onclick="x()">Genuine</p><script>alert(1)</script><img src=x onerror=alert(2)>', generatedAt: new Date().toISOString() });
  await db.write();
  adm = signToken({ ...d.users.find(u => u.id === 'sf1'), vendorRootId: 'sf1' });
  other = signToken({ ...d.users.find(u => u.id === 'sf2'), vendorRootId: 'sf2' });
});
test.after(() => server.close());

test('the report link shows the full detail: conversation, evidence, activity record and a clean written report', async () => {
  const r = await call('GET', '/api/public/case/share_s1_token_long_enough');
  assert.equal(r.status, 200);
  assert.equal(r.body.conversation.length, 2);
  assert.equal(r.body.conversation[0].speaker, 'Executive');
  assert.match(r.body.conversation[1].speaker, /^Customer/);
  assert.ok(r.body.documents.length >= 1 && r.body.custody.length >= 1 && Array.isArray(r.body.photos));
  const all = JSON.stringify(r.body);
  assert.ok(!all.includes('49.36.12.7'), 'IP addresses are not shown to outside viewers');
  assert.ok(!all.includes('9811112222'), 'full phone numbers are not shown to outside viewers');
  assert.ok(!/<script|onerror|onclick/i.test(r.body.report.html), 'the written report cannot carry code');
  assert.match(r.body.report.html, /<h2>Finding<\/h2>/);
  assert.equal((await call('GET', '/api/public/case/wrong-token')).status, 404);
});

test('AI-written HTML is cleaned', () => {
  assert.equal(cleanHtml('<p style="x" onclick="y">a</p><script>z()</script>'), '<p>a</p>');
  assert.equal(cleanHtml('<a href="javascript:alert(1)">x</a><img src=x onerror=alert(1)>'), 'x');
  assert.equal(cleanHtml('<p>1 < 2</p>'), '<p>1 &lt; 2</p>');
  assert.ok(!/<script|alert/i.test(cleanHtml('<scr<script>ipt>alert(1)</script>')));
});

test('a case can only be changed through the allowed fields, and only inside the firm', async () => {
  const r = await call('PATCH', '/api/cases/sc1', adm, { vendorId: 'sf2', reviewState: 'reviewed', shareToken: 'stolen', legalHold: true, aiReview: { finalVerdict: 'verified' }, notes: 'checked' });
  assert.equal(r.status, 200);
  const c = db.data.cases.find(x => x.id === 'sc1');
  assert.equal(c.vendorId, 'sf1'); assert.equal(c.shareToken, 'share_s1_token_long_enough'); assert.equal(c.reviewState, undefined); assert.equal(c.legalHold, undefined); assert.equal(c.aiReview, undefined);
  assert.equal(c.notes, 'checked');
  assert.equal((await call('PATCH', '/api/cases/sc1', adm, { status: 'hacked' })).status, 400);
  assert.equal((await call('PATCH', '/api/cases/sc1', adm, { assignedAgentId: 'sf2' })).status, 400);   // not in this team
  assert.equal((await call('PATCH', '/api/cases/sc1', adm, { assignedAgentId: 'sag' })).status, 200);
  assert.equal((await call('PATCH', '/api/cases/sc2', adm, { notes: 'x' })).status, 404);                 // another firm's case
  assert.equal((await call('POST', '/api/gemini/translate-case/sc2', adm, {})).status, 404);
  assert.equal((await call('POST', '/api/kyc/phone-otp/verify/sc2', adm, { otp: '123456' })).status, 404);
});

test('a login stops working when the account is removed, suspended, or its password is reset', async () => {
  assert.equal((await call('GET', '/api/cases', other)).status, 200);
  const u = db.data.users.find(x => x.id === 'sf2');
  u.tokensValidFrom = new Date(Date.now() + 60000).toISOString();
  assert.equal((await call('GET', '/api/cases', other)).status, 401);
  delete u.tokensValidFrom; u.approved = false; u.status = 'suspended';
  assert.equal((await call('GET', '/api/cases', other)).status, 403);
  u.approved = true;
  const ag = signToken({ ...db.data.users.find(x => x.id === 'sag'), vendorRootId: 'sf1' });
  assert.equal((await call('GET', '/api/cases', ag)).status, 200);
  db.data.users.splice(db.data.users.findIndex(x => x.id === 'sag'), 1);
  assert.equal((await call('GET', '/api/cases', ag)).status, 401);
  assert.equal((await call('POST', '/api/auth/agents', adm, { email: 'new@sf1.test', password: 'short', name: 'N' })).status, 400);   // weak password refused
});

test('WhatsApp messages without a valid signature are refused; files on disk need a signed link', async () => {
  const body = Buffer.from('{"a":1}');
  const good = 'sha256=' + require('crypto').createHmac('sha256', 'sec').update(body).digest('hex');
  assert.equal(wa.isValidSignature(body, good, 'sec'), true);
  assert.equal(wa.isValidSignature(body, good, 'other'), false);
  assert.equal(wa.isValidSignature(body, undefined, 'sec'), false);
  const keep = process.env.WHATSAPP_APP_SECRET; delete process.env.WHATSAPP_APP_SECRET;
  assert.equal(wa.isValidSignature(body, good, undefined), false, 'no App Secret saved: nothing is trusted');
  if (keep) process.env.WHATSAPP_APP_SECRET = keep;
  const storage = require('../src/services/storage');
  const url = await storage.saveFile(Buffer.from('x'), 'cases/sc1/t.txt', 'text/plain');
  if (url.startsWith('/media/')) {
    assert.equal((await fetch(base + url)).status, 403);
    assert.equal((await fetch(base + await storage.signedUrl(url))).status, 200);
    assert.equal((await fetch(base + (await storage.signedUrl(url)).replace(/s=.{4}/, 's=0000'))).status, 403);
  }
  assert.equal(storage.localPath('/media/../../etc/passwd'), null);
});

test('the data export carries no passwords, keys or case links', () => {
  const out = JSON.stringify(require('../src/services/backup').safeExport());
  assert.ok(!out.includes('share_s1_token_long_enough'));
  assert.ok(!/"passwordHash":"\$2/.test(out));
});
