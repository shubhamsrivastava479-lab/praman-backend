// 6-digit codes sent to a mobile number: on WhatsApp first, or by SMS. Same rules as the email codes:
// valid 10 minutes, works once, 5 wrong tries, 3 codes an hour per number, 30 seconds apart.
const crypto = require('crypto');
const { db } = require('../db');
const sms = require('./sms');
const store = new Map();
const secret = () => process.env.JWT_SECRET || 'praman';
const hash = (key, code) => crypto.createHash('sha256').update(secret() + '|' + key + '|' + code).digest('hex');
const mobile10 = v => { const d = String(v || '').replace(/\D/g, ''); return /^[6-9]\d{9}$/.test(d.slice(-10)) && d.length >= 10 ? d.slice(-10) : null; };

function channels() {
  const wa = !!require('./wa-platform').account(db.data);
  return { whatsapp: wa, sms: sms.available() };
}
function prune() { const now = Date.now(); for (const [k, v] of store) if ((!v.exp || now > v.exp) && !(v.sends || []).some(t => now - t < 3600e3)) store.delete(k); }
async function issue(kind, mobile, want) {
  if (store.size > 500) prune();
  const m = mobile10(mobile);
  if (!m) return { status: 400, error: 'Enter a valid 10-digit mobile number.' };
  const ch = channels();
  if (!ch.whatsapp && !ch.sms) return { status: 503, error: 'Mobile codes are not switched on yet. Please use email, or contact us.' };
  const key = kind + '|' + m, now = Date.now();
  const cur = store.get(key) || { sends: [] };
  cur.sends = cur.sends.filter(t => now - t < 3600e3);
  if (cur.sends.length >= 3) return { status: 429, error: 'Too many codes for this number. Please try again in an hour.' };
  if (cur.sends.length && now - cur.sends[cur.sends.length - 1] < 30e3) return { status: 429, error: 'Please wait 30 seconds before asking for another code.' };
  const code = String(crypto.randomInt(100000, 1000000));
  const order = want === 'sms' ? ['sms', 'whatsapp'] : ['whatsapp', 'sms'];
  let used = null;
  for (const c of order) {
    if (!ch[c]) continue;
    try {
      if (c === 'whatsapp') await require('./b2c').sendLoginCode(m, code);
      else await sms.send(m, `Your Praman code is ${code}. Valid for 10 minutes. Do not share it. - SatyaSakshi`);
      used = c; break;
    } catch { /* try the other way */ }
  }
  if (!used) return { status: 502, error: 'We could not send the code. Please check the number and try again.' };
  cur.sends.push(now);
  Object.assign(cur, { hash: hash(key, code), exp: now + 10 * 60e3, tries: 0 });
  store.set(key, cur);
  return { ok: true, channel: used };
}
function check(kind, mobile, code) {
  const m = mobile10(mobile), key = kind + '|' + m, cur = store.get(key), c = String(code || '').replace(/\D/g, '').slice(0, 6);
  if (!m || !cur || !cur.hash || Date.now() > cur.exp) return { status: 400, error: 'Please get a new code and enter it.' };
  if (cur.tries >= 5) return { status: 429, error: 'Too many wrong codes. Please ask for a new one.' };
  if (!(c.length === 6 && crypto.timingSafeEqual(Buffer.from(hash(key, c)), Buffer.from(cur.hash)))) { cur.tries++; return { status: 400, error: 'That code is not correct.' }; }
  store.delete(key);
  return { ok: true, mobile: m };
}
module.exports = { issue, check, mobile10, channels };
