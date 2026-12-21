// Self-serve launch: a firm signs up, is switched on at once, and adds money to its wallet online.
// Everything here is a Super Admin choice (db.data.platformSettings.selfServe); default is OFF, so nothing changes
// until it is switched on.
const { db, uid } = require('../db');
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);

function settings(data = db.data) {
  const s = ((data.platformSettings || {}).selfServe) || {};
  return { autoApprove: s.autoApprove === true, welcomeCredit: Math.max(0, num(s.welcomeCredit, 0)), minTopup: Math.max(1, num(s.minTopup, 500)), maxTopup: Math.max(1, num(s.maxTopup, 50000)) };
}

// Run when a firm is approved, by Super Admin (once, after checking its details) or automatically:
// services as asked, pay-as-you-go wallet billing (only if Super Admin has not set another model), welcome credit (once).
function onApproved(data, user, { notify } = {}) {
  const plans = require('./plans'), wallet = require('./wallet');
  user.approved = true; user.status = 'approved'; user.approvedAt = new Date().toISOString();
  if (!Array.isArray(user.services) && Array.isArray(user.requestedServices) && user.requestedServices.length) user.services = user.requestedServices.filter(s => plans.SERVICES[s]);
  if (!(user.billing && user.billing.model)) user.billing = { ...(user.billing || {}), model: 'wallet' };
  const credit = settings(data).welcomeCredit;
  if (credit > 0 && !user.welcomeCredited && user.billing.model === 'wallet') {
    wallet.topup(data, user.id, { amount: credit, mode: 'welcome', reference: 'WELCOME', note: 'Welcome credit', by: 'system' }, { notify: notify || (() => {}) });
    user.welcomeCredited = true;
  }
  return user;
}
function activate(data, user, opts) { user.autoApproved = true; return onApproved(data, user, opts); }

// Tell the firm it can start (email; best effort).
async function tellApproved(user, baseUrl) {
  const to = (user.profile && user.profile.contactEmail) || user.email;
  if (!to) return false;
  const url = (baseUrl || process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  try {
    return await require('./notifications').sendMail(to, 'Your Praman account is approved',
      `Hello ${(user.profile && user.profile.contactName) || ''},\n\nYour firm ${user.vendorName || ''} is approved on Praman.\n\n1. Log in${url ? ': ' + url + '/login.html' : ''}\n2. Open Settings > Wallet and add money (UPI, card or net banking)\n3. Start your first verification straight away.\n\nSatyaSakshi LLP · Praman`);
  } catch { return false; }
}

module.exports = { settings, activate, onApproved, tellApproved };
