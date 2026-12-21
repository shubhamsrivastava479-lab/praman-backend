const express = require('express');
const { db } = require('../db');
const { rateLimit } = require('../services/security');
const storage = require('../services/storage');
const { buildAiReport } = require('../services/ai-report');
const { documentRows, recordingRows, chatRows, photoRows, conversationRows, publicEvent } = require('../services/report-files');
const { cleanHtml } = require('../services/sanitize');

const router = express.Router();
router.use(rateLimit({ windowMs: 60_000, max: 30 })); // protects against token-guessing

// No requireAuth here on purpose — this is what the shared link uses.
// Only fields safe to show an external viewer are returned: no vendor
// internals, no WhatsApp/KYC credentials, nothing beyond this one case's
// own evidence, transcript, and report.
router.get('/case/:token', async (req, res) => {
  await db.read();
  const c = db.data.cases.find(x => x.shareToken && x.shareToken === req.params.token);
  if (!c || c.erasedAt) return res.status(404).json({ error: 'This link is invalid or has been revoked.' });

  const raw = await storage.signEvidenceList(db.data.evidence.filter(e => e.caseId === c.id));
  const report = db.data.reports.filter(r => r.caseId === c.id).slice(-1)[0] || null;
  const vendor = db.data.users.find(u => u.id === c.vendorId);
  const profiles = require('../services/service-profiles');
  const checklist = Object.entries(c.pivcChecklist || {}).filter(([, v]) => v && (v.status || v.notes))
    .map(([k, v]) => ({ label: profiles.SECTION_LABELS[k] || k, status: v.status || '', notes: String(v.notes || '').slice(0, 2000) }));
  const rv = c.aiReview || null;
  res.json({
    firm: vendor ? vendor.vendorName || '' : '',
    // shared link: ID numbers (PAN, Aadhaar) in the read text are partly hidden
    documents: documentRows(c, raw).map(d => { const { redactIdsInText: h } = require('../services/security'); return { ...d, text: h(d.text), english: h(d.english), keyDetails: h(d.keyDetails) }; }),
    recordings: recordingRows(c, raw),
    chats: chatRows(c, raw),
    photos: photoRows(c, raw),
    conversation: conversationRows(db.data.transcripts.filter(t => t.caseId === c.id)),
    custody: db.data.custody.filter(x => x.caseId === c.id).sort((x, y) => String(x.timestamp).localeCompare(String(y.timestamp))).map(x => ({ at: x.timestamp, event: publicEvent(x.event) })),
    caseRef: c.caseRef || '',
    claimNo: c.claimNo,
    insuredName: c.insuredName,
    vehicleNo: c.vehicleNo,
    district: c.district,
    policyNo: c.policyNo,
    caseType: c.caseType,
    caseTypeLabel: require('../services/ai-call-engine').typeLabel(c),
    status: c.status,
    createdAt: c.createdAt, completedAt: c.completedAt || null,
    checklist,
    pivcResult: c.pivcResult,
    screenCheck: c.screenCheck ? { at: c.screenCheck.at, shown: c.screenCheck.shown, refused: c.screenCheck.refused } : null,
    review: rv ? { finalVerdict: rv.finalVerdict, remarks: rv.remarks, reviewerName: rv.reviewerName, reviewerDesignation: rv.reviewerDesignation, reviewedAt: rv.reviewedAt } : null,
    // the detailed AI report page is used as soon as the AI call has anything to show
    hasAiReport: !!(c.aiCall && (['completed', 'handoff'].includes(c.aiCall.status) || (c.aiCall.answers || []).length)),
    lastKnownLocation: c.lastKnownLocation || null,
    reportFields: c.reportFields,
    report: report ? { html: cleanHtml(report.html), generatedAt: report.generatedAt } : null
  });
});

// Who to write to about privacy (shown on the privacy page).
router.get('/privacy-info', async (req, res) => {
  await db.read();
  const ps = db.data.platformSettings || {};
  res.json({ contact: process.env.PRIVACY_CONTACT_EMAIL || ps.privacyContact || '' });
});

// PDF of the report for an external viewer (same shared token).
router.get('/ai-report/:token/pdf', async (req, res) => {
  await db.read();
  const c = db.data.cases.find(x => x.shareToken && x.shareToken === req.params.token);
  if (!c || !c.aiCall || c.erasedAt) return res.status(404).json({ error: 'This link is invalid or has been revoked.' });
  try {
    const evidence = await storage.signEvidenceList(db.data.evidence.filter(e => e.caseId === c.id));
    const custody = db.data.custody.filter(x => x.caseId === c.id);
    const vendor = db.data.users.find(u => u.id === c.vendorId);
    const R = buildAiReport(c, { evidence, custody, transcripts: db.data.transcripts.filter(t => t.caseId === c.id), writtenReport: db.data.reports.filter(r => r.caseId === c.id).slice(-1)[0], firm: vendor ? vendor.vendorName || '' : '', publicView: true });
    const buf = await require('../services/report-pdf').render(R, { logoDataUrl: vendor && vendor.logoDataUrl });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="Praman_Report_${String(R.case.claimNo || R.case.caseRef).replace(/[^A-Za-z0-9_-]/g, '')}.pdf"` }).send(buf);
  } catch (e) { console.error('PDF error:', e.message); res.status(500).json({ error: 'The PDF could not be made.' }); }
});

// AI-assisted verification report for an external viewer (same shared token).
router.get('/ai-report/:token', async (req, res) => {
  await db.read();
  const c = db.data.cases.find(x => x.shareToken && x.shareToken === req.params.token);
  if (!c || !c.aiCall || c.erasedAt) return res.status(404).json({ error: 'This link is invalid or has been revoked.' });
  const evidence = await storage.signEvidenceList(db.data.evidence.filter(e => e.caseId === c.id));
  const custody = db.data.custody.filter(x => x.caseId === c.id);
  const vendor = db.data.users.find(u => u.id === c.vendorId);
  res.json(buildAiReport(c, { evidence, custody, transcripts: db.data.transcripts.filter(t => t.caseId === c.id), writtenReport: db.data.reports.filter(r => r.caseId === c.id).slice(-1)[0], firm: vendor ? vendor.vendorName || '' : '', publicView: true }));
});

module.exports = router;
