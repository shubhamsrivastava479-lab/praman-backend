// Documents the customer sends on WhatsApp are checked against government records, on their own:
//   PAN card          -> PAN check (number + name + date of birth), or PAN details if no date of birth is printed
//   Driving licence   -> DL check (number + date of birth)
//   RC (registration) -> vehicle RC check (registration number)
// What is printed on the document is then compared with what the API returned (name, date of birth,
// owner name), and the result is kept with the document so the report shows: the document, its text,
// the API result (verified / mismatch / not found) and the full API answer.
// The same number is never checked (and charged) twice for one case.
const { db, uid } = require('../db');
const gl = require('./gridlines');

const LABEL = { pan: 'PAN', pan_detailed: 'PAN', dl: 'Driving licence', rc_detailed: 'Vehicle RC' };
const up = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// From what the AI read on the document, which check to run and with what.
function plan(x = {}) {
  const t = String(x.documentType || '').toLowerCase();
  const dob = normDate(x.dob);
  if (t === 'pan') {
    const pan = up(x.idNumber);
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) return { skip: 'The PAN number could not be read clearly from the card.' };
    if (x.name && dob && gl.keyOf('pan').key) return { api: 'pan', idNumber: pan, input: { panNumber: pan, nameOnPan: String(x.name).trim(), dateOfBirth: dob } };
    return { api: 'pan_detailed', idNumber: pan, input: { panNumber: pan } };
  }
  if (t === 'driving_licence' || t === 'dl') {
    const dl = String(x.idNumber || '').toUpperCase().replace(/[^A-Z0-9 \-\/]/g, '').trim();
    if (dl.replace(/[^A-Z0-9]/g, '').length < 8) return { skip: 'The driving licence number could not be read clearly.' };
    if (!dob) return { skip: 'The date of birth on the driving licence could not be read, so it was not checked.' };
    return { api: 'dl', idNumber: dl, input: { dlNumber: dl, dateOfBirth: dob } };
  }
  if (t === 'rc') {
    const v = up(x.vehicleNo || x.idNumber);
    if (!/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$|^\d{2}BH\d{4}[A-Z]{1,2}$/.test(v)) return { skip: 'The vehicle number could not be read clearly from the RC.' };
    return { api: 'rc_detailed', idNumber: v, input: { rcNumber: v } };
  }
  return null;   // not a document we check
}

// "05/03/1981", "5-3-1981", "1981-03-05" -> "05/03/1981"
function normDate(v) {
  const s = String(v || '').trim();
  let m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(s);
  if (m) return `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return '';
}

// Every value of an API answer as "path: value" rows, for the report.
function flatten(obj, prefix = '', out = []) {
  if (out.length > 120) return out;
  if (obj === null || obj === undefined) return out;
  if (typeof obj !== 'object') { out.push({ field: prefix || 'value', value: String(obj).slice(0, 300) }); return out; }
  if (Array.isArray(obj)) { obj.slice(0, 20).forEach((v, i) => flatten(v, `${prefix}[${i + 1}]`, out)); return out; }
  for (const [k, v] of Object.entries(obj)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}
const pretty = f => f.replace(/\[(\d+)\]/g, ' $1').split('.').map(p => p.replace(/_/g, ' ')).join(' › ');

// First value in the answer whose key looks like one of these names.
function find(rows, re) { const r = rows.find(x => re.test(x.field.split('.').pop())); return r ? r.value : ''; }

const words = s => String(s || '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(w => w.length > 1);
function nameMatch(a, b) {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return null;
  const common = x.filter(w => y.includes(w)).length;
  return common / Math.max(x.length, y.length) >= 0.6 || (common >= 2 && common === Math.min(x.length, y.length));
}
function dateMatch(a, b) { const x = normDate(a) || normDate(String(a).replace(/T.*/, '')), y = normDate(b) || normDate(String(b).replace(/T.*/, '')); return x && y ? x === y : null; }

// Compare what is printed on the document with what the API said.
function compare(api, doc, rows) {
  const checks = [];
  const apiName = find(rows, /^(name|full_?name|name_on_card|registered_name|holder_name|owner_?name|name_as_per_pan|pan_name)$/i);
  const apiDob = find(rows, /^(dob|date_of_birth|birth_date)$/i);
  const said = find(rows, /^(status|pan_status|dl_status|rc_status|message)$/i);
  if (doc.name) checks.push({ field: api === 'rc_detailed' ? 'Owner name' : 'Name', onDocument: doc.name, fromApi: apiName || '(not given)', match: apiName ? nameMatch(doc.name, apiName) : null });
  if (doc.dob && api !== 'rc_detailed') checks.push({ field: 'Date of birth', onDocument: normDate(doc.dob) || doc.dob, fromApi: apiDob || '(not given)', match: apiDob ? dateMatch(doc.dob, apiDob) : null });
  // the PAN check itself answers "does the name / date of birth match"
  const yesNo = rows.filter(r => /match/i.test(r.field)).map(r => r.value.toLowerCase());
  const anyNo = yesNo.some(v => /^(false|n|no|not matched|mismatch)/.test(v)) || checks.some(c => c.match === false);
  const invalid = /invalid|not found|no record|does not exist|inactive|fake/i.test(said);
  const status = invalid ? 'not_found' : anyNo ? 'mismatch' : 'verified';
  return { status, checks, apiSaid: said };
}

const toText = st => ({ verified: 'Verified: the document matches government records', mismatch: 'Mismatch: details on the document do not match the records', not_found: 'Not found / invalid in government records', failed: 'Could not be checked (the service did not answer)', not_configured: 'Not checked: this check is not switched on', skipped: 'Not checked', no_balance: 'Not checked: wallet balance is low' }[st] || st);

// Runs the check for one document (evidence) of a case. Safe to call more than once.
async function verifyEvidence(evidenceId, { by = 'system' } = {}) {
  await db.read();
  const e = db.data.evidence.find(x => x.id === evidenceId);
  if (!e || !e.caseId || !e.docExtract) return null;
  const c = db.data.cases.find(x => x.id === e.caseId);
  if (!c) return null;
  const firm = db.data.users.find(u => u.id === c.vendorId) || {};
  if (firm.autoDocCheck === false && by === 'system') return null;
  const p = plan(e.docExtract);
  if (!p) return null;
  const save = async check => {
    e.apiCheck = { ...check, at: new Date().toISOString(), text: toText(check.status) };
    db.data.custody.push({ id: uid('cust'), caseId: c.id, event: `Document check (${LABEL[check.api] || 'document'}): ${e.apiCheck.text}`, actor: 'kyc_check', timestamp: e.apiCheck.at });
    await db.write();
    return e.apiCheck;
  };
  if (p.skip) return save({ api: null, status: 'skipped', message: p.skip });
  if (!gl.keyOf(p.api).key) return save({ api: p.api, status: 'not_configured', message: `Add the API key for "${gl.APIS[p.api].label}" in Super Admin to check this automatically.` });

  // the same number in this case was already checked: use that answer, no second charge
  const before = db.data.evidence.find(x => x !== e && x.caseId === c.id && x.apiCheck && x.apiCheck.resultId && x.apiCheck.api === p.api && x.apiCheck.idKey === up(p.idNumber));
  let result;
  if (before) result = (db.data.apiResults || []).find(r => r.id === before.apiCheck.resultId);
  if (!result) {
    try {
      ({ result } = await gl.call({ api: p.api, input: p.input, user: { id: by, email: by === 'system' ? 'automatic document check' : by }, vendorId: c.vendorId, caseId: c.id }));
    } catch (err) {
      return saveFresh(evidenceId, c.id, { api: p.api, idKey: up(p.idNumber), status: err.code === 'WALLET_LOW' ? 'no_balance' : 'failed', message: String(err.message || '').slice(0, 200) });
    }
  }
  const rows = flatten(result.data);
  const cmp = compare(p.api, e.docExtract, rows);
  return saveFresh(evidenceId, c.id, { api: p.api, label: gl.APIS[p.api].label, idKey: up(p.idNumber), resultId: result.id, ...cmp,
    response: rows.map(r => ({ field: pretty(r.field), value: r.value })) });
}
// gl.call saves the database, so look the document up again before writing the result on it.
async function saveFresh(evidenceId, caseId, check) {
  await db.read();
  const e = db.data.evidence.find(x => x.id === evidenceId);
  if (!e) return null;
  e.apiCheck = { ...check, at: new Date().toISOString(), text: toText(check.status) };
  db.data.custody.push({ id: uid('cust'), caseId, event: `Document check (${LABEL[check.api] || 'document'}): ${e.apiCheck.text}`, actor: 'kyc_check', timestamp: e.apiCheck.at });
  await db.write();
  return e.apiCheck;
}

// What the AI read, kept with the document: only what the checks need (never an Aadhaar number).
function keepExtract(x) {
  if (!x) return null;
  const t = String(x.documentType || '').toLowerCase();
  if (!['pan', 'driving_licence', 'dl', 'rc'].includes(t)) return null;
  return { documentType: t, idNumber: String(x.idNumber || '').slice(0, 30), name: String(x.name || '').slice(0, 120), dob: String(x.dob || '').slice(0, 20), vehicleNo: String(x.vehicleNo || '').slice(0, 20) };
}

module.exports = { plan, compare, flatten, normDate, nameMatch, verifyEvidence, keepExtract, toText };
