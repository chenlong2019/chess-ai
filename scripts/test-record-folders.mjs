import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { chromium } from 'playwright-core';

const source = name => new URL('../src/xiangqi/' + name, import.meta.url);
const oldRecord = { id: 'legacy', saved: 1, title: '旧棋谱', plies: 0, body: '旧注解' };

async function checkFolders(call) {
  assert.deepEqual((await call('listRecords', null)).map(row => row.id), [oldRecord.id]);
  assert.equal((await call('loadRecord', oldRecord.id)).body, oldRecord.body);
  const [first, same] = await Promise.all([call('createFolder', '  比赛  '), call('createFolder', '比赛')]);
  assert.deepEqual(first, same);
  assert.match(first.id, /^[a-zA-Z0-9-]+$/);
  const second = await call('createFolder', '教学');
  assert.equal((await call('listFolders')).length, 2);
  const rows = Array.from({ length: 230 }, (_, i) => ({
    ...oldRecord, folderId: first.id, id: '比赛-' + i, title: '同名对局', saved: i, body: '原始注解',
  }));
  const counts = await Promise.all([call('insertRecordsIfAbsent', rows), call('insertRecordsIfAbsent', [...rows, rows[0]])]);
  assert.equal(counts.reduce((a, b) => a + b), rows.length);
  assert.equal((await call('listRecords', first.id)).length, rows.length);
  assert.equal((await call('listRecords', second.id)).length, 0);
  const invalid = rows.map((entry, index) => ({
    ...entry, folderId: second.id, id: index === rows.length - 1 ? {} : '另一盘-' + index,
  }));
  await assert.rejects(call('insertRecordsIfAbsent', invalid));
  assert.equal((await call('listRecords', second.id)).length, 0);
  // Older save callers send no folderId when editing a record.
  const edited = { ...oldRecord, id: rows[0].id, body: '本机批注' };
  await call('saveRecord', edited);
  assert.equal(await call('insertRecordIfAbsent', rows[0]), false);
  const saved = await call('loadRecord', edited.id);
  assert.equal(saved.body, edited.body);
  assert.equal(saved.folderId, first.id);
  await call('deleteRecord', rows[1].id);
  assert.equal((await call('listRecords', first.id)).length, rows.length - 1);
  assert.equal((await call('listRecords')).length, rows.length);
  await checkConditionalWrites(call, first.id);
}

async function checkConditionalWrites(call, folderId) {
  const versions = ['甲', '乙'].map(body => ({ ...oldRecord, id: 'study-race', folderId, body, title: body }));
  async function race(writers, expectation) {
    const results = await Promise.allSettled(writers.map(record => call('saveRecord', record, expectation)));
    assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(results.find(result => result.status === 'rejected').reason.code, 'RECORD_CHANGED');
    return writers[results.findIndex(result => result.status === 'fulfilled')];
  }
  const first = await race(versions, null);
  const updates = versions.map(record => ({ ...record, folderId: undefined, title: record.title+'改', body: record.body+'改' }));
  const second = await race(updates, first.body);
  const stored = await call('loadRecord', first.id);
  assert.equal(stored.body, second.body);
  assert.equal(stored.folderId, folderId);
  assert.equal((await call('listRecords', folderId)).find(row => row.id === first.id).title, second.title);
  await call('deleteRecord', first.id);
  await assert.rejects(call('saveRecord', second, second.body), { code: 'RECORD_CHANGED' });
  assert.equal(await call('loadRecord', first.id), null);
  assert.ok(!(await call('listRecords')).some(row => row.id === first.id));
}

let sqlite;
export async function openDatabaseAsync() {
  const api = {
    execAsync: async sql => sqlite.exec(sql),
    getAllAsync: async (sql, ...args) => sqlite.prepare(sql).all(...args),
    getFirstAsync: async (sql, ...args) => sqlite.prepare(sql).get(...args),
    runAsync: async (sql, ...args) => sqlite.prepare(sql).run(...args.flat()),
    withExclusiveTransactionAsync: async task => {
      sqlite.exec('BEGIN');
      try { await task(api); sqlite.exec('COMMIT'); }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  return api;
}

test('SQLite upgrades old records and preserves folder membership during batch imports and edits', async t => {
  sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, saved INTEGER, title TEXT, plies INTEGER, body TEXT)');
  sqlite.prepare('INSERT INTO records VALUES (?, ?, ?, ?, ?)').run(...Object.values(oldRecord));
  const nativeModule = source('recordLibrary.ts').href;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === nativeModule && specifier === 'expo-sqlite') return { url: import.meta.url, shortCircuit: true };
    if (context.parentURL === nativeModule && specifier === './recordLibrary.types') return { url: source('recordLibrary.types.ts').href, shortCircuit: true };
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const library = await import(nativeModule);
  await checkFolders((method, ...args) => library[method](...args));
});

test('IndexedDB upgrades v1 summaries and commits batch imports together with their folder index', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'http://library.test';
  await page.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Library test</title>' });
    const file = path === '/library' ? 'recordLibrary.web.ts' : 'recordLibrary.types.ts';
    await route.fulfill({ contentType: 'text/javascript', body: stripTypeScriptTypes(await readFile(source(file), 'utf8')) });
  });
  await page.goto(origin);
  await page.evaluate(record => new Promise((resolve, reject) => {
    const open = indexedDB.open('xiangqi-records', 1);
    open.onupgradeneeded = () => {
      const { body: _body, ...summary } = record;
      open.result.createObjectStore('records', { keyPath: 'id' }).put(record);
      open.result.createObjectStore('summaries', { keyPath: 'id' }).put(summary);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { open.result.close(); resolve(); };
  }), oldRecord);
  await checkFolders(async (method, ...args) => {
    // Playwright serializes ordinary errors without their application code.
    const response = await page.evaluate(async ([name, parameters]) => {
      const api = await import(new URL('/library', location.href).href);
      try { return { value: await api[name](...parameters) }; }
      catch (error) {
        if (error.code !== 'RECORD_CHANGED') throw error;
        return { code: error.code, message: error.message };
      }
    }, [method, args]);
    if (response.code) throw Object.assign(new Error(response.message), { code: response.code });
    return response.value;
  });
});
