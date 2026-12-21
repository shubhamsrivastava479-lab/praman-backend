// DigiLocker through Gridlines: the person logs in to DigiLocker themselves and chooses what to share.
//   1. start()      Gridlines init  -> a DigiLocker login link (sent to the person)
//   2. the person logs in and shares; DigiLocker sends them back to /digilocker/return
//   3. onReturn()   records granted / denied, then lists the shared documents
//   4. fetchFiles() asks Gridlines which documents were issued and saves the list with the case
// Paths for step 3-4 are the Gridlines defaults; Super Admin can change them (Gridlines checks, "digilocker_files").
const { db, uid } = require('../db');
const gl = require('./gridlines');
const { redactIdsInText } = require('./security');

const FILES_PATH = '/digilocker/fetch-issued-files';
const sessions = () => (db.data.digilockerSessions ||= []);
const baseUrl = req => (process.env.PUBLIC_BASE_URL && !/your-deployed/i.test(process.env.PUBLIC_BASE_URL) ? process.env.PUBLIC_BASE_URL.replace(/\/$/, '') : `${req.protocol}://${req.get('host')}`);
const custody = (caseId, event) => caseId && db.data.custody.push({ id: uid('cust'), caseId, event, actor: 'digilocker', timestamp: new Date().toISOString() });

async function start({ req, user, caseId, mobile, consent }) {
  const sid = uid('dgl');
  const { txn, result } = await gl.call({ api: 'digilocker', input: { mobile, redirectUri: `${baseUrl(req)}/digilocker/return?s=${sid}` }, user, vendorId: user.vendorRootId, caseId, consent });
  const d = result.data || {};
  if (!d.authorization_url) throw Object.assign(new Error('DigiLocker did not give a login link. Try again.'), { code: 'PROVIDER_REJECTED' });
  const s = { id: sid, vendorId: user.vendorRootId, caseId: caseId || null, transactionId: d.transaction_id || null, authorizationUrl: d.authorization_url, status: 'link_created', createdAt: new Date().toISOString(), txnId: txn.id, files: [] };
  sessions().push(s);
  custody(caseId, 'DigiLocker login link created');
  await db.write();
  return s;
}

async function fetchFiles(s) {
  const k = gl.keyOf('digilocker');
  if (!k.key) throw Object.assign(new Error('No API key is set for DigiLocker.'), { code: 'NOT_CONFIGURED' });
  const path = (((db.data.platformSettings || {}).gridlinesApis || {}).digilocker_files || {}).path || FILES_PATH;
  const url = new URL(gl.BASE + path); url.searchParams.set('transaction_id', s.transactionId);
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
  let json;
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'X-API-Key': k.key, 'X-Auth-Type': gl.authType(), 'X-Transaction-ID': s.transactionId } });
    json = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((json && json.message) || `HTTP ${r.status}`);
  } catch (e) {
    s.filesError = String(e.name === 'AbortError' ? 'Timed out' : e.message).slice(0, 200);
    await db.write();
    throw e;
  } finally { clearTimeout(timer); }
  const data = json && json.data !== undefined ? json.data : json;
  const list = data.files || data.issued_files || data.documents || (Array.isArray(data) ? data : []);
  s.files = list.map(f => ({ name: f.name || f.description || f.doc_type || 'Document', type: f.doc_type || f.type || '', issuer: f.issuer || '', date: f.date || '', uri: f.uri || '' })).slice(0, 100);
  s.filesError = null; s.fetchedAt = new Date().toISOString(); s.status = 'files_listed';
  const c = s.caseId && db.data.cases.find(x => x.id === s.caseId);
  if (c) {
    db.data.evidence.push({ id: uid('ev'), caseId: c.id, source: 'kyc_check', type: 'digilocker_files', caption: 'DigiLocker documents shared by the person',
      analysis: { documentType: 'digilocker', visibleText: redactIdsInText(JSON.stringify(s.files)).slice(0, 6000), notableDetails: '' }, receivedAt: s.fetchedAt });
    custody(c.id, `DigiLocker: ${s.files.length} document(s) shared by the person`);
  }
  await db.write();
  return s;
}

// Called when DigiLocker sends the person back. Returns what to show them (nothing private).
async function onReturn({ sid, code, transactionId }) {
  await db.read();
  const s = sessions().find(x => x.id === sid);
  if (!s || (s.transactionId && transactionId && s.transactionId !== transactionId)) return { ok: false, message: 'This DigiLocker link is not valid.' };
  if (s.status !== 'link_created') return { ok: s.status !== 'denied', message: s.status === 'denied' ? 'You did not allow access to DigiLocker.' : 'Thank you. Your documents were already shared.' };
  if (String(code) === '1004') {
    s.status = 'granted'; custody(s.caseId, 'Person allowed DigiLocker access'); await db.write();
    try { await fetchFiles(s); } catch { /* the vendor can retry from the case */ }
    return { ok: true, message: 'Thank you. Your documents were shared successfully. You can close this page.' };
  }
  s.status = 'denied'; custody(s.caseId, 'Person did not allow DigiLocker access'); await db.write();
  return { ok: false, message: 'You did not allow access to DigiLocker. You can close this page.' };
}

module.exports = { start, fetchFiles, onReturn, sessions };
