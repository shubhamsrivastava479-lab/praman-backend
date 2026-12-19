const { test } = require('node:test');
const assert = require('node:assert');
require('./helpers');
const { db } = require('../src/db');
const claude = require('../src/services/claude');
const gemini = require('../src/services/gemini');

test('Claude request is built from a Gemini-style request: text, image and PDF yes; audio and video no', () => {
  assert.strictEqual(claude.toBlocks({ contents: [{ parts: [{ inlineData: { mimeType: 'audio/ogg', data: 'AAA' } }] }] }), null);
  assert.strictEqual(claude.toBlocks({ contents: [{ parts: [{ text: 'hi' }, { inlineData: { mimeType: 'video/mp4', data: 'x' } }] }] }), null);
  const b = claude.toBlocks({ contents: [{ parts: [{ text: 'read' }, { inlineData: { mimeType: 'image/jpeg', data: 'QQ==' } }, { inlineData: { mimeType: 'application/pdf', data: 'UA==' } }] }] });
  assert.deepStrictEqual(b.map(x => x.type), ['text', 'image', 'document']);
  assert.strictEqual(claude.unfence('```json\n{"a":1}\n```'), '{"a":1}');
});

test('when Gemini fails, the same job is done by Claude; the caller sees a normal answer', async () => {
  await db.read();
  (db.data.platformSettings ||= {}).geminiApiKey = 'g-key'; db.data.platformSettings.anthropicApiKey = 'sk-ant-test';
  await db.write();
  const real = global.fetch, seen = [];
  global.fetch = async (url, o) => {
    seen.push(String(url));
    if (/generativelanguage/.test(String(url))) return { ok: false, status: 503, text: async () => 'overloaded', json: async () => ({}) };
    const body = JSON.parse(o.body);
    assert.ok(body.model.startsWith('claude-') && o.headers['x-api-key'] === 'sk-ant-test');
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'नमस्ते' }], usage: { input_tokens: 10, output_tokens: 3 } }), text: async () => '' };
  };
  try {
    const out = await gemini.translateText('Hello', 'Hindi');
    assert.ok(/नमस्ते/.test(out));
    assert.ok(seen.some(u => /api\.anthropic\.com/.test(u)) && seen.some(u => /generativelanguage/.test(u)));
    // speech has no Claude back-up: the Gemini error is shown
    await assert.rejects(gemini.generateSpeech('Hello'), /503|overloaded|TTS|busy/i);
    // audio cannot go to Claude either
    await assert.rejects(gemini.transcribeAndTranslateAudio('AAAA', 'audio/ogg'));
  } finally { global.fetch = real; }
});

test('no AI key at all: a clear "not set up" message with status 503, not a crash', async () => {
  await db.read();
  delete db.data.platformSettings.geminiApiKey; delete db.data.platformSettings.anthropicApiKey; await db.write();
  const g = process.env.GEMINI_API_KEY, a = process.env.ANTHROPIC_API_KEY; delete process.env.GEMINI_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  try { await assert.rejects(gemini.translateText('Hello', 'Hindi'), e => e.status === 503 && /not set up/.test(e.message)); }
  finally { if (g) process.env.GEMINI_API_KEY = g; if (a) process.env.ANTHROPIC_API_KEY = a; }
});
