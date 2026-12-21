// Makes AI-written HTML safe to show in a browser.
//
// The written report is drafted by an AI model from what the customer said and sent. A customer
// could try to smuggle code into it ("<script>…", onerror=…, javascript: links). This keeps only a
// short list of plain formatting tags, removes every attribute, and turns everything else into text.
const ALLOWED = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'p', 'b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'br', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'div', 'span', 'small', 'sup', 'sub']);
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|noscript|template|svg|math|form|textarea|select|button|link|meta|base|head|title)\b[\s\S]*?(<\/\1\s*>|$)/gi;

const escText = s => s.replace(/&(?!(?:[a-z]{2,8}|#\d{1,7}|#x[0-9a-f]{1,6});)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function cleanHtml(input, { maxLength = 200000 } = {}) {
  let html = String(input == null ? '' : input).slice(0, maxLength);
  html = html.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<!\[CDATA\[[\s\S]*?(\]\]>|$)/g, '').replace(/<![^>]*>/g, '').replace(/<\?[\s\S]*?(\?>|$)/g, '');
  let prev;
  do { prev = html; html = html.replace(DROP_WITH_CONTENT, ''); } while (html !== prev);

  let out = '', i = 0;
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    out += escText(html.slice(i, m.index));
    const name = m[2].toLowerCase();
    if (ALLOWED.has(name)) {
      if (m[1]) out += `</${name}>`;
      else if (name === 'td' || name === 'th') {
        // the only attributes kept: how many columns / rows a table cell spans
        const span = k => { const x = new RegExp('\\b' + k + '\\s*=\\s*["\']?(\\d{1,2})', 'i').exec(m[3]); return x ? ` ${k}="${x[1]}"` : ''; };
        out += `<${name}${span('colspan')}${span('rowspan')}>`;
      } else out += `<${name}>`;
    }
    i = tagRe.lastIndex;
  }
  out += escText(html.slice(i));
  return out;
}

// Plain text only (names, notes typed by people): no tags at all.
const cleanText = (v, max = 500) => String(v == null ? '' : v).replace(/[<>]/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

module.exports = { cleanHtml, cleanText };
