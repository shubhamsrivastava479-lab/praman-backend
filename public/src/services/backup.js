// Automatic daily backups of all data (not the files — those already live in the bucket).
//
// What is saved: every collection except platformSettings (it holds API keys and secrets, so it is
// never copied into a backup) and the backup list itself. Saved as backups/YYYY-MM-DD.json.gz in the
// same file storage (Cloudflare R2, or local disk when R2 is not set up). The last 14 are kept.
//
// "verify" opens a saved backup and checks it against what was recorded when it was made,
// without changing anything. "restore" replaces the data with the backup (after saving a
// safety copy of the current data first, so a restore can itself be undone).
const zlib = require('zlib');
const { db, uid } = require('../db');
const storage = require('./storage');

const KEEP = 14;
const SKIP = new Set(['platformSettings', 'backupLog']);
const day = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

const counts = data => Object.fromEntries(Object.entries(data).filter(([k]) => !SKIP.has(k)).map(([k, v]) => [k, Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 0)]));

// Backups hold personal data and login records, so the file itself is locked (AES-256-GCM) before it is
// stored. The key comes from BACKUP_KEY (or JWT_SECRET if that is not set): keep that value safe, a backup
// cannot be opened without it. Older backups made before this are still read as they are.
const crypto = require('crypto');
const MAGIC = Buffer.from('PRMENC1');
const keyOf = () => { const k = process.env.BACKUP_KEY || process.env.JWT_SECRET; return k ? crypto.createHash('sha256').update('praman-backup|' + k).digest() : null; };
function lock(buf) {
  const key = keyOf();
  if (!key) return buf;
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), enc]);
}
function unlock(buf) {
  if (buf.length < MAGIC.length + 28 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) return buf;   // an older, unlocked backup
  const key = keyOf();
  if (!key) throw new Error('This backup is locked and the key (BACKUP_KEY or JWT_SECRET) is not set.');
  const iv = buf.subarray(MAGIC.length, MAGIC.length + 12), tag = buf.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAuthTag(tag);
  try { return Buffer.concat([d.update(buf.subarray(MAGIC.length + 28)), d.final()]); }
  catch { throw new Error('This backup cannot be opened: the key (BACKUP_KEY / JWT_SECRET) is different from when it was made, or the file was changed.'); }
}

function snapshot() {
  const data = {};
  for (const [k, v] of Object.entries(db.data)) if (!SKIP.has(k)) data[k] = v;
  const body = { app: 'praman', version: 1, at: new Date().toISOString(), counts: counts(data), data };
  return { buf: lock(zlib.gzipSync(Buffer.from(JSON.stringify(body)))), counts: body.counts };
}

// A copy of the data for people to download: everything that works as a key or a password is removed
// (password records, two-step secrets, WhatsApp / API / storage keys, case links). It is for reading
// and analysis; restoring is done from the locked automatic backups.
const SECRET_KEY = /^(passwordHash|totpSecret|totpPending|token|appSecret|webhookSecret|apiKeyHash|selfToken|shareToken|secretAccessKey|accessKeyId|key)$|(ApiKey|KeySecret|Secret|Password|AccessKey)$/;
function redact(value, inSettings = false) {
  if (Array.isArray(value)) return value.map(v => redact(v, inSettings));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const secret = SECRET_KEY.test(k) || (inSettings && typeof v === 'string' && /key|secret|token|password/i.test(k));
    out[k] = secret ? (v ? '[removed]' : v) : redact(v, inSettings || k === 'platformSettings' || k === 'integration');
  }
  return out;
}
const safeExport = () => redact(Object.fromEntries(Object.entries(db.data).filter(([k]) => k !== 'backupLog')));

async function run({ now = new Date(), label = '' } = {}) {
  const { buf, counts: cnt } = snapshot();
  const name = `backups/${day(now)}${label ? '-' + label : ''}-${now.getTime().toString(36)}.json.gz`;
  const url = await storage.saveFile(buf, name, 'application/gzip');
  const entry = { id: uid('bkp'), name, url, at: now.toISOString(), bytes: buf.length, counts: cnt, label: label || 'daily', verifiedAt: null };
  (db.data.backupLog ||= []).push(entry);
  // keep the newest KEEP automatic backups; safety copies made before a restore are kept too
  const auto = db.data.backupLog.filter(b => b.label === 'daily');
  for (const old of auto.slice(0, Math.max(0, auto.length - KEEP))) {
    try { await storage.deleteFile(old.url); } catch (e) { console.error('Old backup not deleted:', e.message); }
    db.data.backupLog = db.data.backupLog.filter(b => b.id !== old.id);
  }
  await db.write();
  return entry;
}

async function load(entry) {
  const raw = zlib.gunzipSync(unlock(await storage.readFile(entry.url)));
  const body = JSON.parse(raw.toString('utf8'));
  if (!body || body.app !== 'praman' || !body.data || typeof body.data !== 'object') throw new Error('This file is not a Praman backup.');
  return body;
}

// Non-destructive check: can it be opened, and does it match what was recorded?
async function verify(entry) {
  const body = await load(entry);
  const now = counts(body.data), was = entry.counts || {};
  const diff = Object.keys(was).filter(k => was[k] !== now[k]);
  if (diff.length) throw new Error('The backup does not match what was recorded for: ' + diff.join(', '));
  entry.verifiedAt = new Date().toISOString();
  await db.write();
  return { ok: true, counts: now, at: body.at };
}

async function restore(entry) {
  const body = await load(entry);
  const safety = await run({ label: 'before-restore' });   // so this restore can be undone
  for (const [k, v] of Object.entries(body.data)) if (!SKIP.has(k)) db.data[k] = v;
  await db.write();
  return { restored: Object.keys(body.data).length, safetyBackup: safety.id, counts: counts(db.data) };
}

// Called by the scheduler once an hour: makes today's backup after 02:00 India time if there is none yet.
async function tick(now = new Date()) {
  const istHour = new Date(now.getTime() + 5.5 * 3600e3).getUTCHours();
  if (istHour < 2) return { made: false };
  const today = day(now);
  if ((db.data.backupLog || []).some(b => b.label === 'daily' && day(new Date(b.at)) === today)) return { made: false };
  const e = await run({ now });
  return { made: true, id: e.id };
}

module.exports = { run, verify, restore, tick, snapshot, counts, safeExport, redact, lock, unlock };
