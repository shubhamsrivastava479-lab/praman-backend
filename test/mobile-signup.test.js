const { test } = require('node:test');
const assert = require('node:assert');
require('./helpers');
process.env.DEMO_RATE_MAX = '100';
const http = require('http');
const notifications = require('../src/services/notifications');
const captcha = require('../src/services/captcha');
const b2c = require('../src/services/b2c');
const { hashPassword } = require('../src/services/auth');
const { db, uid } = require('../src/db');
const pic = () => { const c = captcha.create(); return { captchaId: c.id, captchaAnswer: c.answer }; };

test('register a firm with a mobile number, then log in with a code (mobile and email); no password needed', async () => {
  const { app } = require('../src/server');
  await db.read();
  const server = http.createServer(app); await new Promise(r => server.listen(0, r));
  test.after(() => server.close());
  const port = server.address().port;
  const call = (method, path, body) => new Promise(r => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ port, path, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => r({ s: res.statusCode, j: b ? JSON.parse(b) : {} })); });
    req.end(data);
  });
  process.env.LOGIN_OTP = 'off';
  (db.data.whatsappAccounts ||= []).push({ id: 'waP', vendorId: 'platform', phoneNumberId: '1', token: 't' });
  db.data.platformSettings = { ...(db.data.platformSettings || {}), whatsappAccountId: 'waP' };
  const sent = [];
  b2c.sendLoginCode = async (m, code) => { sent.push({ m, code }); };
  const mails = [];
  notifications.transport = () => ({});
  notifications.sendMail = async (to, subject, text) => { mails.push({ to, text }); return true; };

  // register
  let r = await call('POST', '/api/auth/register-mobile/code', { mobile: '12345', ...pic() });
  assert.equal(r.s, 400);
  r = await call('POST', '/api/auth/register-mobile/code', { mobile: '98765 43210', channel: 'whatsapp', ...pic() });
  assert.equal(r.s, 200); assert.equal(r.j.channel, 'whatsapp'); assert.equal(sent.at(-1).m, '9876543210');
  assert.equal((await call('POST', '/api/auth/register-mobile/verify', { mobile: '9876543210', code: '000000' === sent.at(-1).code ? '111111' : '000000' })).s, 400);
  r = await call('POST', '/api/auth/register-mobile/verify', { mobile: '9876543210', code: sent.at(-1).code });
  assert.equal(r.s, 200); assert.ok(r.j.onboardToken);
  const form = { onboardToken: r.j.onboardToken, firmName: 'Mobile Firm', contactName: 'Ravi', contactEmail: 'ravi@mobilefirm.in', mobile: '9876543210', pan: 'ABCDE1234F', address: '12 Main Road, Lucknow', city: 'Lucknow', state: 'UP', pincode: '226001', services: ['pivc_life'] };
  assert.equal((await call('POST', '/api/auth/vendor-register', { ...form, mobile: '9999999999' })).s, 400);   // not the verified number
  r = await call('POST', '/api/auth/vendor-register', form);
  assert.equal(r.s, 201, JSON.stringify(r.j)); assert.equal(r.j.status, 'pending');
  const u = db.data.users.find(x => x.email === 'ravi@mobilefirm.in');
  assert.ok(u && u.signupMethod === 'mobile' && u.mobileVerified);

  // pending firm cannot log in even with a valid code
  r = await call('POST', '/api/auth/login-code/request', { identifier: '9876543210', ...pic() });
  assert.equal(r.s, 200);
  r = await call('POST', '/api/auth/login-code/verify', { identifier: '9876543210', code: sent.at(-1).code });
  assert.equal(r.s, 403);

  // approved: log in by mobile code
  const fresh = db.data.users.find(x => x.email === 'ravi@mobilefirm.in'); fresh.approved = true; fresh.status = 'approved'; await db.write();
  const mobileCode = require('../src/services/mobile-code');
  // the email typed at mobile signup was never proved, so it cannot be used for code login
  const mailsBefore = mails.length;
  r = await call('POST', '/api/auth/login-code/request', { identifier: 'ravi@mobilefirm.in', ...pic() });
  assert.equal(r.s, 200); assert.equal(mails.length, mailsBefore);
  // log in with the mobile code (move the clock past the 30-second gap)
  const realNow = Date.now; Date.now = () => realNow() + 31000;
  try { r = await call('POST', '/api/auth/login-code/request', { identifier: '9876543210', ...pic() }); } finally { Date.now = realNow; }
  assert.equal(r.s, 200); assert.equal(r.j.channel, 'whatsapp');
  assert.equal((await call('POST', '/api/auth/login-code/verify', { identifier: '9876543210', code: sent.at(-1).code === '123456' ? '654321' : '123456' })).s, 400);
  r = await call('POST', '/api/auth/login-code/verify', { identifier: '9876543210', code: sent.at(-1).code });
  assert.equal(r.s, 200, JSON.stringify(r.j)); assert.ok(r.j.token); assert.equal(r.j.user.role, 'vendor_admin');

  // unknown account: same answer, no code sent
  const before = mails.length;
  r = await call('POST', '/api/auth/login-code/request', { identifier: 'nobody@nowhere.in', ...pic() });
  assert.equal(r.s, 200); assert.equal(mails.length, before);

  // two-step-login users and the platform admin cannot use codes
  const sa = { id: uid('user'), email: 'admin@praman.in', role: 'super_admin', passwordHash: await hashPassword('Secret123'), approved: true, createdAt: new Date().toISOString() };
  db.data.users.push(sa);
  r = await call('POST', '/api/auth/login-code/request', { identifier: sa.email, ...pic() });
  assert.equal(r.s, 200); assert.equal(mails.length, before);
  assert.equal(mobileCode.mobile10('+91 98765-43210'), '9876543210');
  delete process.env.LOGIN_OTP;
});
