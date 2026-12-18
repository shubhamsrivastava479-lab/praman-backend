const { test } = require('node:test');
const assert = require('node:assert');
require('./helpers');
const { db } = require('../src/db');
const ss = require('../src/services/self-serve');
const wallet = require('../src/services/wallet');
const wp = require('../src/services/wallet-pay');

test('self-serve is off by default; when on, a new firm is switched on with wallet billing and welcome credit', async () => {
  await db.read();
  assert.strictEqual(ss.settings().autoApprove, false);
  (db.data.platformSettings ||= {}).selfServe = { autoApprove: true, welcomeCredit: 100 };
  const u = { id: 'ssu1', email: 'a@firm.in', role: 'vendor_admin', approved: false, status: 'pending', requestedServices: ['pivc'] };
  db.data.users.push(u);
  ss.activate(db.data, u);
  assert.ok(u.approved && u.status === 'approved' && u.billing.model === 'wallet');
  assert.strictEqual(wallet.walletOf(db.data, 'ssu1').balance, 100);
});

test('online wallet payment is credited once, even if the browser and the webhook both report it', async () => {
  await db.read();
  const ps = (db.data.platformSettings ||= {}); ps.b2c = { ...(ps.b2c || {}), razorpayKeyId: 'rzp_test', razorpayKeySecret: 'sec' };
  ps.selfServe = { autoApprove: true, minTopup: 100, maxTopup: 5000 };
  const u = db.data.users.find(x => x.id === 'ssu1');
  const real = global.fetch; global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ id: 'order_X1' }) });
  try {
    await assert.rejects(wp.createOrder(u, u, 50), /between/);
    const r = await wp.createOrder(u, u, 500);
    assert.strictEqual(r.pay.amount, 50000);
    const sig = require('crypto').createHmac('sha256', 'sec').update('order_X1|pay_1').digest('hex');
    await assert.rejects(wp.confirm('ssu1', r.orderId, { razorpay_order_id: 'order_X1', razorpay_payment_id: 'pay_1', razorpay_signature: 'bad' }), /could not be confirmed/);
    await wp.confirm('ssu1', r.orderId, { razorpay_order_id: 'order_X1', razorpay_payment_id: 'pay_1', razorpay_signature: sig });
    await wp.onWebhookPayment({ order_id: 'order_X1', id: 'pay_1', amount: 50000 });
    await wp.confirm('ssu1', r.orderId, { razorpay_order_id: 'order_X1', razorpay_payment_id: 'pay_1', razorpay_signature: sig });
    assert.strictEqual(wallet.walletOf(db.data, 'ssu1').balance, 600);   // 100 welcome + 500, once
  } finally { global.fetch = real; }
});

test('manual approval (once): the firm gets wallet billing + services and can add money and start at once', async () => {
  await db.read();
  (db.data.platformSettings ||= {}).selfServe = { autoApprove: false, welcomeCredit: 50 };
  const u = { id: 'ssu2', email: 'b@firm.in', role: 'vendor_admin', approved: false, status: 'pending', requestedServices: ['pivc_life'], vendorName: 'B Firm' };
  db.data.users.push(u);
  ss.onApproved(db.data, u);
  assert.ok(u.approved && u.billing.model === 'wallet' && u.services.includes('pivc_life'));
  assert.strictEqual(wallet.walletOf(db.data, 'ssu2').balance, 50);
  ss.onApproved(db.data, u);                                      // approving again never gives the credit twice
  assert.strictEqual(wallet.walletOf(db.data, 'ssu2').balance, 50);
  const set = { id: 'ssu3', role: 'vendor_admin', approved: false, requestedServices: [], billing: { model: 'subscription' } };
  ss.onApproved(db.data, set);
  assert.strictEqual(set.billing.model, 'subscription');          // a model chosen by Super Admin is never overwritten
});
