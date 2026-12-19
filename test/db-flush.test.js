const { test } = require('node:test');
const assert = require('node:assert');
require('./helpers');
const { PgStore } = require('../src/db');

test('database save finds exactly the changed, new and removed records', async () => {
  const st = Object.create(PgStore.prototype); st.snap = new Map(); st.TABLE = 'x';
  const sent = [];
  st.pool = { connect: async () => ({ query: async (q, args) => { sent.push([q.trim().split(/\s+/)[0], args]); return {}; }, release() {} }) };
  const data = { cases: Array.from({ length: 9000 }, (_, i) => ({ id: 'c' + i, n: i })), platformSettings: { a: 1 } };
  assert.deepStrictEqual(await st.flush(data), { upserted: 9001, deleted: 0 });
  assert.deepStrictEqual(await st.flush(data), { upserted: 0, deleted: 0 });
  data.cases[10].n = 'changed';
  assert.deepStrictEqual(await st.flush(data), { upserted: 1, deleted: 0 });
  data.cases.splice(20, 2); data.cases.push({ id: 'new' });
  assert.deepStrictEqual(await st.flush(data), { upserted: 1, deleted: 2 });
  data.platformSettings.a = 2;
  assert.deepStrictEqual(await st.flush(data), { upserted: 1, deleted: 0 });
  delete data.platformSettings;
  assert.deepStrictEqual(await st.flush(data), { upserted: 0, deleted: 1 });
});
