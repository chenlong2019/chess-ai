import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { chromium } from 'playwright-core';

const source = name => new URL('../src/xiangqi/' + name, import.meta.url);
const emptyStorage = 'data:text/javascript,' + encodeURIComponent(
  'export default {getItem:async()=>null,setItem:async()=>{},removeItem:async()=>{}};',
);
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
  await checkFolderDeletion(call, first, second);
}

async function checkFolderDeletion(call, folder, other) {
  const annotated = {
    id: 'cbl:' + folder.id + ':archive:00000001', folderId: folder.id, saved: 500, title: '比赛复盘',
    plies: 1, result: '进行中', body: JSON.stringify({
      format: 'xiangqi-record', version: 1, turn: 'black', cursor: 1,
      moves: [['red', 7, 7, 4, 7]], annotations: { 1: '中炮' },
      variations: [{ parent: -1, start: 0, moves: [['red', 7, 9, 6, 7]], annotations: { 1: '另一走法' } }],
    }),
  };
  const sibling = { ...annotated, id: 'different-game', folderId: other.id };
  await call('insertRecordsIfAbsent', [annotated, sibling]);
  const before = await call('listRecords', folder.id);
  const originalRoot = await call('loadRecord', oldRecord.id);
  await call('deleteFolder', folder.id);
  await call('deleteFolder', folder.id);
  assert.deepEqual((await call('listFolders')).map(f => f.id), [other.id]);
  assert.deepEqual(await call('listRecords', folder.id), []);
  const root = await call('listRecords', null);
  assert.equal(root.length, before.length + 1);
  assert.deepEqual(root.filter(row => row.id !== oldRecord.id), before.map(row => ({ ...row, folderId: null })));
  assert.deepEqual(await call('loadRecord', annotated.id), { ...annotated, folderId: null });
  assert.deepEqual(await call('loadRecord', oldRecord.id), originalRoot);
  assert.deepEqual(await call('loadRecord', sibling.id), sibling);
  assert.deepEqual((await call('listRecords', other.id)).map(row => row.id), [sibling.id]);

  // A save dialog or import may still hold the deleted folder ID.
  const updated = { ...annotated, title: '续编' };
  await call('saveRecord', updated, annotated.body);
  assert.deepEqual(await call('loadRecord', updated.id), { ...updated, folderId: null });
  const late = { ...annotated, id: 'late-import' };
  assert.equal(await call('insertRecordsIfAbsent', [late, annotated]), 1);
  assert.deepEqual(await call('loadRecord', late.id), { ...late, folderId: null });
  assert.ok((await call('listRecords', null)).some(row => row.id === late.id));
  assert.deepEqual(await call('listRecords', folder.id), []);

  const empty = await call('createFolder', folder.name);
  assert.deepEqual(await call('listRecords', empty.id), []);
  const concurrent = { ...annotated, folderId: empty.id, id: 'concurrent-import' };
  await Promise.all([call('deleteFolder', empty.id), call('insertRecordIfAbsent', concurrent)]);
  assert.deepEqual(await call('loadRecord', concurrent.id), { ...concurrent, folderId: null });
  assert.ok((await call('listRecords', null)).some(row => row.id === concurrent.id));
  assert.deepEqual((await call('listFolders')).map(f => f.id), [other.id]);
}

async function checkBulkDeletion(call) {
  const folder = await call('createFolder', '批量删除测试');
  const other = await call('createFolder', '保留目录');
  const folders = await call('listFolders');
  const root = await call('listRecords', null);
  const rows = Array.from({ length: 1030 }, (_, i) => ({
    ...oldRecord, id: `bulk-${i}`, folderId: folder.id, saved: i, title: '同名棋谱', body: `批注 ${i}`,
  }));
  const unfiled = { ...oldRecord, id: 'unfiled-copy', folderId: null };
  await call('insertRecordsIfAbsent', [...rows, unfiled]);
  assert.equal(await call('deleteRecords', [], folder.id), 0);
  const ids = rows.slice(1).map(row => row.id);
  // The selection was made before this record moved to another folder.
  const moved = { ...rows[1], folderId: other.id };
  await call('saveRecord', moved);
  const selection = [...ids, ids[1], 'missing', unfiled.id];
  assert.equal(await call('deleteRecords', selection, folder.id), rows.length - 2);
  assert.equal(await call('deleteRecords', selection, folder.id), 0);
  assert.deepEqual((await call('listRecords', folder.id)).map(row => row.id), [rows[0].id]);
  assert.deepEqual(await call('loadRecord', rows[0].id), rows[0]);
  assert.equal(await call('loadRecord', ids[1]), null);
  assert.equal(await call('loadRecord', ids.at(-1)), null);
  assert.deepEqual(await call('loadRecord', unfiled.id), unfiled);
  assert.equal(await call('deleteRecords', [unfiled.id, rows[0].id, moved.id], null), 1);
  assert.equal(await call('loadRecord', unfiled.id), null);
  assert.deepEqual(await call('listRecords', null), root);
  assert.deepEqual(await call('loadRecord', rows[0].id), rows[0]);
  assert.deepEqual(await call('loadRecord', moved.id), moved);
  assert.deepEqual(await call('listFolders'), folders);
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
export async function deleteDatabaseAsync() {}

test('SQLite preserves records across upgrades, imports, edits and folder deletion', async t => {
  sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY, saved INTEGER, title TEXT, plies INTEGER, body TEXT)');
  sqlite.prepare('INSERT INTO records VALUES (?, ?, ?, ?, ?)').run(...Object.values(oldRecord));
  const nativeModule = source('recordLibrary.ts').href;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === '@react-native-async-storage/async-storage') return { url: emptyStorage, shortCircuit: true };
    if (context.parentURL === nativeModule && specifier === 'expo-sqlite') return { url: import.meta.url, shortCircuit: true };
    if (context.parentURL === nativeModule && specifier === './recordLibrary.types') return { url: source('recordLibrary.types.ts').href, shortCircuit: true };
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const library = await import(nativeModule);
  await checkFolders((method, ...args) => library[method](...args));
  await t.test('SQLite deletes only the selected records still in the current folder', () =>
    checkBulkDeletion((method, ...args) => library[method](...args)));
  const folder = await library.createFolder('回滚');
  await t.test('SQLite rolls back earlier deletes if a later batch fails', async () => {
    const rows = Array.from({ length: 210 }, (_, i) => ({ ...oldRecord, id: `rollback-${i}`, folderId: folder.id }));
    await library.insertRecordsIfAbsent(rows);
    sqlite.exec(`CREATE TRIGGER fail_batch AFTER DELETE ON records WHEN OLD.id = 'rollback-209'
      BEGIN SELECT RAISE(ABORT, 'batch rollback'); END`);
    await assert.rejects(library.deleteRecords(rows.map(row => row.id), folder.id), /batch rollback/);
    assert.equal((await library.listRecords(folder.id)).length, rows.length);
    assert.deepEqual(await library.loadRecord(rows[0].id), rows[0]);
    sqlite.exec('DROP TRIGGER fail_batch');
    assert.equal(await library.deleteRecords(rows.map(row => row.id), folder.id), rows.length);
  });
  const record = { ...oldRecord, id: 'rollback', folderId: folder.id };
  await library.saveRecord(record);
  sqlite.exec("CREATE TRIGGER fail_folder_delete AFTER DELETE ON record_folders BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  await assert.rejects(library.deleteFolder(folder.id), /test rollback/);
  assert.ok((await library.listFolders()).some(item => item.id === folder.id));
  assert.deepEqual(await library.loadRecord(record.id), record);
  assert.deepEqual((await library.listRecords(folder.id)).map(item => item.id), [record.id]);
});

test('CBL reimport follows current folders and keeps every edited unfiled copy', async t => {
  sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const libraryURL = source('recordLibrary.ts').href + '?cbl-folders';
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === '@react-native-async-storage/async-storage') return { url: emptyStorage, shortCircuit: true };
    if (specifier === './recordLibrary') return { url: libraryURL, shortCircuit: true };
    if (specifier === 'expo-sqlite') return { url: import.meta.url, shortCircuit: true };
    if (specifier.startsWith('.') && context.parentURL) {
      for (const ext of ['.ts', '.js']) {
        const url = new URL(specifier + ext, context.parentURL);
        if (existsSync(url)) return { url: url.href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const { importCblRecords } = await import(source('importCbl.ts').href);
  const library = await import(libraryURL);
  // A synthetic CBL with one annotated move from the standard opening.
  const bytes = process.env.CBL_YINCHUAN_FILE ? await readFile(process.env.CBL_YINCHUAN_FILE) :
    Buffer.from('Q0NCcmlkZ2UVAAAAAQAAAN0AAAB4nGNgIBcwQunZDAwMUlpWXlFZVV2zNDrEzcPLpwsqGjoGJhY2TlRuFjEJKZnCSMAsKgFGMC53Z2DIyy9J5eUCABBlDds=', 'base64');
  const total = process.env.CBL_YINCHUAN_FILE ? 45 : 1;
  const edited = new Map();
  for (const name of ['开局', '残局', '开局']) {
    const folder = await library.createFolder(name);
    const imports = await Promise.all([importCblRecords(bytes, folder.id), importCblRecords(bytes, folder.id)]);
    assert.equal(imports[0].added + imports[1].added, total);
    const rows = await library.listRecords(folder.id);
    assert.equal(rows.length, total);
    const record = await library.loadRecord(rows[0].id);
    const body = JSON.parse(record.body);
    body.annotations[0] = '笔记 ' + edited.size;
    const updated = { ...record, body: JSON.stringify(body) };
    await library.saveRecord(updated, record.body);
    edited.set(record.id, updated.body);
    await library.deleteFolder(folder.id);
    assert.equal((await importCblRecords(bytes, null)).added, 0);
    assert.equal((await importCblRecords(bytes, folder.id)).added, 0);
  }
  assert.equal(edited.size, 3);
  assert.equal((await library.listRecords(null)).length, 3 * total);
  for (const [id, body] of edited) assert.equal((await library.loadRecord(id)).body, body);
});

test('IndexedDB keeps records and their index in sync through imports, edits and folder deletion', async t => {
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
  async function call(method, ...args) {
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
  }
  await checkFolders(call);
  await t.test('IndexedDB deletes only the selected records still in the current folder', () => checkBulkDeletion(call));
  await t.test('IndexedDB abort restores both summaries and game bodies', async () => {
    const folder = await call('createFolder', '中断删除');
    const rows = [1, 2].map(saved => ({ ...oldRecord, id: `abort-${saved}`, folderId: folder.id, saved }));
    await call('insertRecordsIfAbsent', rows);
    const ids = rows.map(row => row.id);
    const aborted = await page.evaluate(async ([ids, folderId]) => {
      const api = await import(new URL('/library', location.href).href);
      const remove = IDBObjectStore.prototype.delete;
      try {
        IDBObjectStore.prototype.delete = function(key) {
          const request = remove.call(this, key);
          if (this.name === 'records' && key === ids[0]) {
            request.onsuccess = () => this.transaction.abort();
          }
          return request;
        };
        return await api.deleteRecords(ids, folderId).then(() => false, () => true);
      } finally {
        IDBObjectStore.prototype.delete = remove;
      }
    }, [ids, folder.id]);
    assert.ok(aborted);
    assert.deepEqual((await call('listRecords', folder.id)).map(row => row.id), [...ids].reverse());
    for (const row of rows) assert.deepEqual(await call('loadRecord', row.id), row);
    assert.equal(await call('deleteRecords', ids, folder.id), 2);
  });
});
