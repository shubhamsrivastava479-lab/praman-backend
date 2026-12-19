// Claude (Anthropic) as the back-up brain. Gemini stays first; if every Gemini model fails (key missing, quota,
// busy, timeout) the same request is sent to Claude, so a demo or a live call does not stop.
// Works for text, images and PDFs. Claude cannot listen to audio or watch video, so speech-to-text, video
// description and voice (TTS) have no Claude back-up: those still need Gemini.
const { getSetting } = require('./platform-settings');
const MODEL = () => process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const LIGHT = () => process.env.CLAUDE_LIGHT_MODEL || 'claude-haiku-5-5';

const key = () => getSetting('anthropicApiKey', 'ANTHROPIC_API_KEY');
const available = async () => !!(await key());

// A Gemini-style request body -> Claude message content. Returns null if something in it Claude cannot read.
function toBlocks(body) {
  const parts = (((body || {}).contents || [])[0] || {}).parts || [];
  const blocks = [];
  for (const p of parts) {
    if (typeof p.text === 'string') { if (p.text) blocks.push({ type: 'text', text: p.text }); continue; }
    const d = p.inlineData || p.inline_data;
    if (!d || !d.data) return null;
    const mime = String(d.mimeType || d.mime_type || '').toLowerCase();
    if (/^image\/(jpeg|png|gif|webp)$/.test(mime)) blocks.push({ type: 'image', source: { type: 'base64', media_type: mime, data: d.data } });
    else if (mime === 'application/pdf') blocks.push({ type: 'document', source: { type: 'base64', media_type: mime, data: d.data } });
    else return null;                                   // audio, video, anything else
  }
  return blocks.length ? blocks : null;
}

const unfence = t => String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

// Same shape as a Gemini reply, so every caller works unchanged.
async function generate(body, { light = false, timeoutMs = 40000 } = {}) {
  const apiKey = await key();
  if (!apiKey) throw new Error('Claude is not set up (no ANTHROPIC_API_KEY).');
  const blocks = toBlocks(body);
  if (!blocks) throw new Error('Claude cannot read audio or video.');
  const wantJson = (((body || {}).generationConfig || {}).responseMimeType) === 'application/json';
  if (wantJson) blocks.push({ type: 'text', text: 'Reply with the JSON only: no explanation and no code fence.' });
  const model = light ? LIGHT() : MODEL();
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 4096, messages: [{ role: 'user', content: blocks }] }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`Claude error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  let text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  if (wantJson) text = unfence(text);
  return { candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: (j.usage || {}).input_tokens || 0, candidatesTokenCount: (j.usage || {}).output_tokens || 0 }, _model: model };
}
module.exports = { available, generate, toBlocks, unfence };
