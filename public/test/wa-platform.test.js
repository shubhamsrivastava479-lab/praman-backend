const { test } = require('node:test');
const assert = require('node:assert');
require('./helpers');
const fs = require('fs'), path = require('path');
const plat = require('../src/services/wa-platform');

test('one platform WhatsApp number serves every vendor', () => {
  const data = { whatsappAccounts: [{ id: 'v1', vendorId: 'firmA', phoneNumberId: '1' }, { id: 'p1', vendorId: 'platform', phoneNumberId: '2' }], platformSettings: { whatsappAccountId: 'p1' } };
  assert.equal(plat.accountId(data), 'p1');
  assert.equal(plat.forCase({ whatsappAccountId: 'v1' }, data).id, 'p1');      // old case on a vendor number -> platform number
  assert.equal(plat.account({ whatsappAccounts: [], platformSettings: {} }), null);
  assert.equal(plat.forCase({ whatsappAccountId: 'v1' }, { whatsappAccounts: [{ id: 'v1' }] }).id, 'v1'); // nothing set yet: old number still works
});

test('vendors have no WhatsApp connect screen and the API is Super Admin only', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.ok(!/Verify & connect|connectWhatsApp|whatsappAccountSelect/.test(html));
  const route = fs.readFileSync(path.join(__dirname, '../src/routes/whatsapp-accounts.js'), 'utf8');
  assert.ok(/super_admin/.test(route));
});

test('phone numbers are completed with the country code before sending', () => {
  const { normalizePhone } = require('../src/services/whatsapp');
  assert.equal(normalizePhone('98765 43210'), '919876543210');
  assert.equal(normalizePhone('+91 98765-43210'), '919876543210');
  assert.equal(normalizePhone('09876543210'), '919876543210');
  assert.equal(normalizePhone('0091 9876543210'), '919876543210');
  assert.equal(normalizePhone('14155550123'), '14155550123');
});

test('a case can be sent to its main number, the alternate number, or both', async () => {
  const msg = require('../src/services/customer-message'), wa = require('../src/services/whatsapp');
  const c = { whatsappNumber: '919876543210', altNumber: '9123456789' };
  assert.deepEqual(msg.recipients(c, 'primary'), ['919876543210']);
  assert.deepEqual(msg.recipients(c, 'alt'), ['919123456789']);
  assert.deepEqual(msg.recipients(c, 'both'), ['919876543210', '919123456789']);
  assert.deepEqual(msg.recipients({ whatsappNumber: '919876543210' }, 'both'), ['919876543210']);
  const calls = [], orig = wa.sendTextMessage;
  wa.sendTextMessage = async n => { calls.push(n); if (n.endsWith('3210')) throw new Error('first number failed'); };
  try {
    const r = await msg.sendText(c, 'hi', {}, 'both');          // one number failing does not stop the other
    assert.deepEqual(r.sent, ['919123456789']); assert.deepEqual(r.failed, ['919876543210']);
    await assert.rejects(() => msg.sendText({ whatsappNumber: '919876543210' }, 'hi', {}, 'alt'), /no alternate number/);
  } finally { wa.sendTextMessage = orig; }
});

test('link template: clean English with insurer and firm; 5-variable template when set', () => {
  const msg = require('../src/services/customer-message');
  const c = { insuredName: 'Shubham Srivastava', claimNo: '12345', serviceType: 'pivc_life', caseType: 'pivc', details: { insurerName: 'HDFC Life' } };
  const firm = { vendorName: 'Satya Investigations', followUp: { linkTemplate: 'praman_link' } };
  const t = msg.template(c, { firm, link: 'https://x/l' });
  assert.ok(!/[\u0900-\u097F]/.test(t.params[1]), 'no Hindi inside the English sentence');
  assert.ok(/HDFC Life/.test(t.params[1]) && /Satya Investigations/.test(t.params[1]) && !/^confirming/.test(t.params[1]), t.params[1]);
  const t5 = msg.template(c, { firm: { ...firm, followUp: { linkTemplate: 'praman_link', linkTemplate5: 'praman_request' } }, link: 'https://x/l' });
  assert.strictEqual(t5.name, 'praman_request');
  assert.strictEqual(t5.params.length, 5);
  assert.deepStrictEqual(t5.params.slice(0, 2), ['Shubham Srivastava', 'HDFC Life']);
  assert.strictEqual(t5.params[3], 'Satya Investigations');
  const noNo = msg.template({ ...c, claimNo: '' }, { firm, link: 'l' });
  assert.ok(!/\(\s*policy no\.\s*\)/.test(noNo.params[1]), noNo.params[1]);
});

test('template edited in Meta to 5 variables: Praman sends again with 5 and remembers it', async () => {
  const msg = require('../src/services/customer-message');
  const wa = require('../src/services/whatsapp');
  const real = wa.sendTemplateMessage, calls = [];
  wa.sendTemplateMessage = async (to, name, acc, lang, comps) => {
    const n = comps[0].parameters.length; calls.push(n);
    if (n !== 5) throw Object.assign(new Error(`Could not send template: (#132000) number of localizable_params (${n}) does not match the expected number of params (5)`), { metaCode: 132000 });
    return {};
  };
  try {
    const c = { id: 'tc5', whatsappNumber: '9876543210', insuredName: 'Shubham', claimNo: '1', serviceType: 'pivc_life', details: { insurerName: 'HDFC Life' } };
    const firm = { vendorName: 'Satya', followUp: { linkTemplate: 'claim_investigation_intake' } };
    await msg.sendTemplate(c, {}, { firm, link: 'https://x/l' });
    assert.deepStrictEqual(calls, [3, 5]);
    await msg.sendTemplate(c, {}, { firm, link: 'https://x/l' });
    assert.deepStrictEqual(calls, [3, 5, 5]);                 // learnt: no failed try the second time
    // an unknown count is not guessed: the error is shown
    wa.sendTemplateMessage = async () => { throw Object.assign(new Error('expected number of params (4)'), { metaCode: 132000 }); };
    await assert.rejects(msg.sendTemplate({ ...c, id: 'x' }, {}, { firm: { followUp: { linkTemplate: 'other_tpl' } }, link: 'l' }));
  } finally { wa.sendTemplateMessage = real; }
});
