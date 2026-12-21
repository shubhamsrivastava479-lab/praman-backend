const { test } = require('node:test');
const assert = require('node:assert');
require('./helpers');
const { db } = require('../src/db');
const dv = require('../src/services/doc-verify');

test('which check runs for which document', () => {
  assert.strictEqual(dv.plan({ documentType: 'aadhaar', idNumber: '123412341234' }), null);
  assert.ok(dv.plan({ documentType: 'pan', idNumber: 'abc' }).skip);
  assert.strictEqual(dv.plan({ documentType: 'pan', idNumber: 'ABCDE1234F' }).api, 'pan_detailed');
  const dl = dv.plan({ documentType: 'driving_licence', idNumber: 'UP32 20190012345', dob: '5-3-1981' });
  assert.deepStrictEqual([dl.api, dl.input.dateOfBirth], ['dl', '05/03/1981']);
  assert.ok(dv.plan({ documentType: 'driving_licence', idNumber: 'UP3220190012345' }).skip);
  assert.strictEqual(dv.plan({ documentType: 'rc', vehicleNo: 'MH 12 AB 1234' }).input.rcNumber, 'MH12AB1234');
  assert.strictEqual(dv.keepExtract({ documentType: 'aadhaar', idNumber: '123412341234' }), null);   // never kept
  assert.strictEqual(dv.nameMatch('RAVI KUMAR SHARMA', 'Ravi Kumar Sharma'), true);
  assert.strictEqual(dv.nameMatch('RAVI KUMAR', 'SURESH PATEL'), false);
});

test('PAN sent on WhatsApp: checked with the API, compared, saved for the report, charged once', async () => {
  await db.read();
  (db.data.platformSettings ||= {}).gridlinesKeys = { ...(db.data.platformSettings.gridlinesKeys || {}), pan: 'k', pan_detailed: 'k', dl: 'k' };
  db.data.users.push({ id: 'dvf', role: 'vendor_admin', vendorName: 'F' });
  db.data.cases.push({ id: 'dvc', vendorId: 'dvf', caseRef: 'DV-1' });
  const ex = { documentType: 'pan', idNumber: 'ABCDE1234F', name: 'RAVI KUMAR', dob: '05/03/1981' };
  db.data.evidence.push({ id: 'dve1', caseId: 'dvc', vendorId: 'dvf', source: 'whatsapp', type: 'image', docExtract: ex, analysis: { title: 'PAN card' }, receivedAt: new Date().toISOString() });
  db.data.evidence.push({ id: 'dve2', caseId: 'dvc', vendorId: 'dvf', source: 'whatsapp', type: 'image', docExtract: ex, analysis: { title: 'PAN card again' }, receivedAt: new Date().toISOString() });
  await db.write();
  const real = global.fetch; let calls = 0;
  global.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => ({ data: { pan_data: { name: 'RAVI KUMAR', date_of_birth: '1981-03-05', status: 'VALID' }, name_match: true } }) }; };
  try {
    const a = await dv.verifyEvidence('dve1');
    assert.strictEqual(a.status, 'verified', JSON.stringify(a));
    assert.ok(a.checks.every(x => x.match === true));
    assert.ok(a.response.some(r => /name/.test(r.field)));
    const b = await dv.verifyEvidence('dve2');                       // same PAN in the same case
    assert.strictEqual(b.status, 'verified'); assert.strictEqual(calls, 1);
    const rows = require('../src/services/report-files').documentRows(db.data.cases.find(c => c.id === 'dvc'), db.data.evidence.filter(e => e.caseId === 'dvc'));
    const r = rows.find(x => x.id === 'dve1');
    assert.ok(r.apiCheck && r.apiCheck.status === 'verified' && r.apiCheck.checks.length === 2);
    assert.ok(db.data.custody.some(x => x.caseId === 'dvc' && /Document check \(PAN\): Verified/.test(x.event)));
    // name on the document differs from the record
    db.data.evidence.push({ id: 'dve3', caseId: 'dvc', vendorId: 'dvf', type: 'image', docExtract: { ...ex, idNumber: 'ZZZZZ9999Z', name: 'SURESH PATEL' }, receivedAt: new Date().toISOString() });
    await db.write();
    assert.strictEqual((await dv.verifyEvidence('dve3')).status, 'mismatch');
    // a check without a key is not run and not charged, the report says why
    delete db.data.platformSettings.gridlinesKeys.rc_detailed;
    db.data.evidence.push({ id: 'dve4', caseId: 'dvc', vendorId: 'dvf', type: 'image', docExtract: { documentType: 'rc', vehicleNo: 'MH12AB1234' }, receivedAt: new Date().toISOString() });
    await db.write();
    const n = calls;
    assert.strictEqual((await dv.verifyEvidence('dve4')).status, 'not_configured'); assert.strictEqual(calls, n);
  } finally { global.fetch = real; }
});
