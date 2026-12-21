// Text messages (SMS) through Brevo. In India every SMS needs a registered sender name and template (DLT),
// so this stays OFF until BREVO_API_KEY and a sender (SMS_SENDER, or Super Admin) are set.
const { db } = require('../db');
const sender = () => String(((db.data.platformSettings || {}).smsSender) || process.env.SMS_SENDER || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 11);
const available = () => !!(process.env.BREVO_API_KEY && sender());
async function send(mobile10, text) {
  if (!available()) throw new Error('SMS is not switched on.');
  const r = await fetch('https://api.brevo.com/v3/transactionalSMS/sms', {
    method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: sender(), recipient: '91' + mobile10, content: text, type: 'transactional' })
  });
  if (!r.ok) throw new Error('SMS provider said ' + r.status);
}
module.exports = { available, send, sender };
