// Shared helpers that put every received file (WhatsApp documents, photos,
// videos, voice notes, uploads) and every call recording into a report, with
// the text read from it and a permanent link (/f/<shareToken>/<evidenceId>).

const TYPE_LABEL = {
  image: 'Photo', document: 'Document', video: 'Video', audio: 'Voice note', text: 'Message',
  call_recording: 'Call recording', liveness_selfie: 'Live face photo', liveness_blink: 'Eye-blink check',
  body_standing: 'Full body — standing', body_sitting: 'Full body — sitting',
  live_photo: 'Photo from live video call'
};
const SOURCE_LABEL = { whatsapp: 'WhatsApp', ai_call: 'AI call', participant: 'Customer upload', self_service_upload: 'Customer upload', live_call: 'Live video call', external_call: 'Call recorded by executive', kyc_check: 'ID check', upload: 'Upload' };
const AI_PHOTO = ['liveness_selfie', 'liveness_blink', 'body_standing', 'body_sitting'];
const MAX_TEXT = 4000;

const clip = t => { const s = String(t || ''); return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + ' …' : s; };
const maskNum = n => (n ? '••••••' + String(n).replace(/\D/g, '').slice(-4) : '');

function fileLink(c, e) {
  return c.shareToken && e && e.fileUrl ? `/f/${c.shareToken}/${e.id}` : null;
}

function documentRows(c, evidence) {
  return evidence
    .filter(e => !AI_PHOTO.includes(e.type) && e.type !== 'call_recording')
    .sort((x, y) => new Date(x.receivedAt) - new Date(y.receivedAt))
    .map(e => {
      const a = e.analysis || {};
      return {
        id: e.id,
        kind: TYPE_LABEL[e.type] || e.type,
        source: SOURCE_LABEL[e.source] || String(e.source || 'Upload').replace(/_/g, ' '),
        from: e.senderName || maskNum(e.sender) || '',
        at: e.receivedAt,
        title: a.title || e.fileName || e.caption || TYPE_LABEL[e.type] || 'File',
        caption: e.caption || '',
        documentType: a.documentType || '',
        language: a.language || '',
        text: clip(a.extractedText || (e.type === 'text' ? e.caption : '') || (!a.extractedText && a.visibleText ? a.visibleText : '')),
        english: clip(a.englishText),
        keyDetails: a.keyDetails || '',
        observations: a.observations || (a.notableDetails && a.notableDetails !== a.note ? a.notableDetails : ''),
        note: a.note || '',
        maskedAadhaar: !!a.maskedAadhaar,
        mimeType: e.mimeType || '',
        hasFile: !!e.fileUrl,
        url: /^image\//.test(e.mimeType || '') ? e.fileUrl || null : null,
        link: fileLink(c, e),
        sha256: e.sha256 || '',
        apiCheck: e.apiCheck ? apiView(e.apiCheck) : null
      };
    });
}
// The government-record check of a document, for the report (ID numbers in the answer are partly hidden).
function apiView(a) {
  const { redactIdsInText } = require('./security');
  return {
    label: a.label || '', status: a.status, text: a.text || '', message: a.message || '', at: a.at, apiSaid: a.apiSaid || '',
    checks: (a.checks || []).map(x => ({ field: x.field, onDocument: x.onDocument, fromApi: x.fromApi, match: x.match })),
    response: (a.response || []).slice(0, 120).map(r => ({ field: r.field, value: redactIdsInText(r.value) }))
  };
}

function recordingRows(c, evidence) {
  return evidence
    .filter(e => e.type === 'call_recording')
    .sort((x, y) => new Date(x.receivedAt) - new Date(y.receivedAt))
    .map(e => ({
      id: e.id,
      kind: e.source === 'ai_call' ? 'AI verification call' : e.source === 'external_call' ? ((e.analysis && e.analysis.title) || 'Call') + (e.screenShared ? ' with screen share' : '') + ' (recorded by executive)' : 'Executive video call',
      notes: (e.analysis && e.analysis.keyDetails) || '',
      by: e.takenBy || '',
      caption: e.caption || '',
      at: e.receivedAt,
      mimeType: e.mimeType || '',
      link: fileLink(c, e)
    }));
}

// Every message read from WhatsApp search-result screenshots (claim cases),
// with the D-number of the screenshot it came from and a permanent link.
function chatRows(c, evidence) {
  const docs = documentRows(c, evidence);
  const dno = new Map(docs.map((d, i) => [d.id, 'D' + (i + 1)]));
  const rows = [];
  for (const e of evidence) {
    const shot = e.analysis && e.analysis.chatScreenshot;
    if (!shot || !Array.isArray(shot.entries)) continue;
    const base = { searchTerm: shot.searchTerm || '', screenshot: dno.get(e.id) || '', link: fileLink(c, e), receivedAt: e.receivedAt };
    if (!shot.entries.length) rows.push({ ...base, chat: '', date: '', time: '', sender: '', text: '', english: '', noResults: true });
    for (const x of shot.entries) rows.push({ ...base, chat: x.chat || '', date: x.date || '', time: x.time || '', sender: x.sender || '', text: x.text || '', english: x.english || '' });
  }
  return rows.sort((x, y) => String(x.receivedAt).localeCompare(String(y.receivedAt)));
}

// Every photo of the case (live face photos, full-body photos, photos taken on a live video call,
// photos sent on WhatsApp), with a picture to show and a permanent link to open the original.
function photoRows(c, evidence) {
  return evidence
    .filter(e => e.fileUrl && !e.purgedAt && (AI_PHOTO.includes(e.type) || e.type === 'live_photo' || e.type === 'image' || /^image\//.test(e.mimeType || '')))
    .sort((x, y) => new Date(x.receivedAt) - new Date(y.receivedAt))
    .map(e => ({
      id: e.id, label: (e.analysis && e.analysis.title) || TYPE_LABEL[e.type] || 'Photo', kind: TYPE_LABEL[e.type] || 'Photo',
      source: SOURCE_LABEL[e.source] || String(e.source || 'Upload').replace(/_/g, ' '),
      url: e.fileUrl, link: fileLink(c, e), at: e.receivedAt, caption: e.caption || '',
      location: e.location && e.location.latitude != null ? { latitude: e.location.latitude, longitude: e.location.longitude } : null
    }));
}

// The conversation in order: every question asked and every reply, as it was spoken or typed.
const SPEAKER = { ai: 'AI assistant', ai_agent: 'AI assistant', assistant: 'AI assistant', customer: 'Customer', participant: 'Customer', insured: 'Customer', agent: 'Executive', executive: 'Executive' };
function conversationRows(transcripts) {
  return (transcripts || [])
    .slice()
    .sort((x, y) => String(x.timestamp).localeCompare(String(y.timestamp)))
    .map(t => {
      const sp = String(t.speaker || '');
      const who = SPEAKER[sp.toLowerCase()] || (/^\+?\d[\d\s-]{7,}$/.test(sp) ? 'Customer (' + maskNum(sp) + ')' : sp || 'Speaker');
      const english = clip(t.english || t.original || '');
      return {
        speaker: who, isCustomer: !/^(AI assistant|Executive)$/.test(who),
        text: english, original: t.original && t.original !== t.english ? clip(t.original) : '', language: t.language || '',
        at: t.timestamp, source: t.source === 'ai_call' ? 'AI call' : t.source === 'live_call' ? 'Live video call' : t.source === 'whatsapp_voice_note' ? 'WhatsApp voice note' : (t.source || '')
      };
    })
    .filter(r => r.text);
}

// What an outside viewer may read of an activity-record line: no IP addresses, no full phone numbers.
function publicEvent(event) {
  return String(event || '')
    .replace(/,?\s*(from\s+)?IP\s+[0-9a-f:.]+/gi, '')
    .replace(/\(?\b\d{1,3}(?:\.\d{1,3}){3}\b\)?/g, '')
    .replace(/\b(?:\+?91[\s-]?)?([6-9]\d{5})(\d{4})\b/g, '••••••$2')
    .replace(/\s{2,}/g, ' ').trim();
}

module.exports = { fileLink, documentRows, recordingRows, chatRows, photoRows, conversationRows, publicEvent, AI_PHOTO, TYPE_LABEL };
