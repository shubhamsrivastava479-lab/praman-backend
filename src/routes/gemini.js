const express = require('express');
const gemini = require('../services/gemini');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);
router.use((req, res, next) => require('../services/usage').run({ firmId: req.user && (req.user.vendorRootId || req.user.id) }, next));

router.post('/translate', async (req, res) => {
  const { text, targetLang } = req.body || {};
  if (!text || typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
  if (text.length > 8000) return res.status(400).json({ error: 'The text is too long to translate in one go.' });
  try {
    const translated = await gemini.translateText(text, targetLang || 'English');
    res.json({ translated });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Translation is not available right now. Please try again.' });
  }
});

router.post('/translate-case/:caseId', async (req, res) => {
  await db.read();
  // only a case of the caller's own firm
  const c = db.data.cases.find(x => x.id === req.params.caseId && x.vendorId === req.user.vendorRootId);
  if (!c) return res.status(404).json({ error: 'Case not found' });
  if (['viewer', 'insurer'].includes(req.user.role)) return res.status(403).json({ error: 'Your account is read-only.' });
  const items = db.data.evidence.filter(e => e.caseId === c.id && e.caption).slice(0, 200);
  try {
    for (const item of items) {
      if (!item.captionEn) item.captionEn = await gemini.translateText(item.caption, 'English');
    }
    await db.write();
    res.json({ translated: items.length });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Translation is not available right now. Please try again.' });
  }
});

module.exports = router;
