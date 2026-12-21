// Website marketing settings (Super Admin > Website marketing): the tracking IDs that let Facebook / Instagram / Google
// show Praman ads again to people who visited the site. Nothing is loaded until the visitor accepts cookies.
const { db } = require('../db');
const ID = { metaPixelId: /^\d{8,20}$/, googleTagId: /^(G|GT|AW|UA)-[A-Z0-9-]{4,20}$/i };
function settings(data = db.data) {
  const s = ((data.platformSettings || {}).marketing) || {};
  return { metaPixelId: ID.metaPixelId.test(String(s.metaPixelId || '')) ? String(s.metaPixelId) : '', googleTagId: ID.googleTagId.test(String(s.googleTagId || '')) ? String(s.googleTagId) : '',
    exitPopup: s.exitPopup !== false, banner: s.banner !== false };
}
const publicConfig = () => settings();
function validate(b = {}) {
  const meta = String(b.metaPixelId || '').trim(), g = String(b.googleTagId || '').trim();
  if (meta && !ID.metaPixelId.test(meta)) return { error: 'Meta Pixel ID is only numbers (8 to 20 digits).' };
  if (g && !ID.googleTagId.test(g)) return { error: 'Google tag ID looks like G-XXXXXXXXXX or AW-XXXXXXXXX.' };
  return { value: { metaPixelId: meta, googleTagId: g.toUpperCase(), exitPopup: b.exitPopup !== false, banner: b.banner !== false } };
}
module.exports = { settings, publicConfig, validate };
