// Adding money to a firm's wallet through Razorpay. The wallet is credited ONCE per payment, whichever comes
// first: the browser coming back, or Razorpay's own webhook.
const crypto = require('crypto');
const { db, uid } = require('../db');
const b2c = require('./b2c');
const wallet = require('./wallet');
const selfServe = require('./self-serve');
const RZP = 'https://api.razorpay.com/v1';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const orders = () => (db.data.walletOrders ||= []);
const safeEq = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

async function createOrder(firm, user, amount) {
  const ss = selfServe.settings(), a = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(a) || a < ss.minTopup || a > ss.maxTopup) throw fail(`Enter an amount between Rs. ${ss.minTopup} and Rs. ${ss.maxTopup}.`);
  if (!wallet.isOn(firm)) throw fail('The wallet is not switched on for your account.');
  const st = b2c.settings();
  if (!st.razorpayKeyId || !st.razorpayKeySecret) throw fail('Online payment is not switched on yet. Please use bank transfer or try later.', 503);
  const o = { id: uid('wpo'), vendorId: firm.id, by: user.email, amount: a, status: 'created', createdAt: new Date().toISOString() };
  const r = await fetch(RZP + '/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(st.razorpayKeyId + ':' + st.razorpayKeySecret).toString('base64') },
    body: JSON.stringify({ amount: Math.round(a * 100), currency: 'INR', receipt: o.id.slice(0, 40), notes: { walletOrder: o.id, firm: firm.id } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw fail('Could not start the payment. Please try again.', 502);
  o.razorpayOrderId = j.id;
  orders().push(o);
  return { orderId: o.id, pay: { key: st.razorpayKeyId, orderId: j.id, amount: Math.round(a * 100), currency: 'INR' } };
}

function credit(o, paymentId, via) {
  if (o.status !== 'created') return false;
  o.status = 'paid'; o.paymentId = paymentId; o.paidAt = new Date().toISOString(); o.via = via;
  wallet.topup(db.data, o.vendorId, { amount: o.amount, mode: 'razorpay', reference: paymentId, note: 'Online payment', by: o.by });
  return true;
}

// The browser comes back with the payment details (checked with the secret).
async function confirm(firmId, orderId, p) {
  const o = orders().find(x => x.id === orderId && x.vendorId === firmId);
  if (!o) throw fail('Payment not found.', 404);
  if (o.status === 'paid') return o;
  const st = b2c.settings();
  const want = crypto.createHmac('sha256', st.razorpayKeySecret).update(o.razorpayOrderId + '|' + (p.razorpay_payment_id || '')).digest('hex');
  if (p.razorpay_order_id !== o.razorpayOrderId || !safeEq(want, p.razorpay_signature)) throw fail('The payment could not be confirmed. If money was taken it will be added after checking.');
  credit(o, p.razorpay_payment_id, 'app');
  await db.write();
  return o;
}

// Razorpay's webhook: returns true if it was a wallet payment.
async function onWebhookPayment(pay) {
  const o = orders().find(x => x.razorpayOrderId === pay.order_id);
  if (!o) return false;
  if (Math.round(o.amount * 100) === Number(pay.amount)) { credit(o, pay.id, 'webhook'); await db.write(); }
  return true;
}

module.exports = { createOrder, confirm, onWebhookPayment, orders };
