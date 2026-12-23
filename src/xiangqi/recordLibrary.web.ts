import { folderFromName, normalizedRecordTitle, recordChangedError, sortFolders, type RecordFolder, type RecordSummary, type SavedRecord, type SelectArchiveRows } from './recordLibrary.types';

const recordStores = ['records', 'summaries'];
const legacyDbName = 'xiangqi-records';
const legacyClaimKey = 'xiangqi.records.legacy-claimed';
let activeScope = '';
let legacyClaim: Promise<void> | undefined;

export function setRecordLibraryScope(scope: string | null) {
  activeScope = scope?.trim() || '';
}

export async function getRecordLibraryScope() {
  return activeScope;
}

function databaseName(scope = activeScope) {
  return scope ? `${legacyDbName}:${scope}` : legacyDbName;
}

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 2);
    open.onupgradeneeded = ({ oldVersion }) => {
      const db = open.result;
      const summaries = oldVersion === 0
        ? db.createObjectStore('summaries', { keyPath: 'id' })
        : open.transaction!.objectStore('summaries');
      if (oldVersion === 0) db.createObjectStore('records', { keyPath: 'id' });
      db.createObjectStore('folders', { keyPath: 'id' });
      summaries.createIndex('byFolder', 'folderId');
      if (oldVersion === 1) {
        // IndexedDB cannot index null. Index the old summaries under the root key,
        // without loading or rewriting the game bodies during migration.
        const scan = summaries.openCursor();
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor) return;
          cursor.update({ ...cursor.value, folderId: '' });
          cursor.continue();
        };
      }
    };
    open.onerror = () => reject(open.error ?? new Error('无法打开棋谱数据库'));
    open.onsuccess = () => resolve(open.result);
  });
}

function readAll<T>(db: IDBDatabase, store: string) {
  return new Promise<T[]>((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error ?? new Error('无法读取本地棋谱'));
  });
}

function legacyClaimed() {
  try { return localStorage.getItem(legacyClaimKey) === '1'; } catch { return false; }
}

function markLegacyClaimed() {
  try { localStorage.setItem(legacyClaimKey, '1'); } catch { /* Private browsing may block storage. */ }
}

// Existing installations predate account separation. Assign their unscoped local
// library once to the first account that signs in, then remove the legacy store.
async function claimLegacyRecords(scope: string) {
  if (legacyClaimed()) return;
  if (legacyClaim) {
    await legacyClaim;
    return;
  }
  legacyClaim = (async () => {
    if (legacyClaimed()) return;
    const legacy = await openDatabase(legacyDbName);
    let records: SavedRecord[] = [], summaries: unknown[] = [], folders: RecordFolder[] = [];
    try {
      [records, summaries, folders] = await Promise.all([
        readAll<SavedRecord>(legacy, 'records'),
        readAll<unknown>(legacy, 'summaries'),
        readAll<RecordFolder>(legacy, 'folders'),
      ]);
    } finally {
      legacy.close();
    }
    if (records.length || summaries.length || folders.length) {
      const target = await openDatabase(databaseName(scope));
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = target.transaction(['records', 'summaries', 'folders'], 'readwrite');
          const recordStore = tx.objectStore('records');
          const summaryStore = tx.objectStore('summaries');
          const folderStore = tx.objectStore('folders');
          for (const record of records) recordStore.put(record);
          for (const summary of summaries) summaryStore.put(summary);
          for (const folder of folders) folderStore.put(folder);
          tx.oncomplete = () => resolve();
          tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('本地棋谱迁移失败'));
        });
      } finally {
        target.close();
      }
    }
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(legacyDbName);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
    markLegacyClaimed();
  })().finally(() => { legacyClaim = undefined; });
  await legacyClaim;
}

async function transact<T>(
  stores: string | string[], mode: IDBTransactionMode,
  action: (tx: IDBTransaction, setResult: (value: T) => void) => void,
): Promise<T> {
  const scope = activeScope;
  if (scope) await claimLegacyRecords(scope);
  const db = await openDatabase(databaseName(scope));
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction | undefined;
    try {
      const transaction = db.transaction(stores, mode);
      tx = transaction;
      let result: T;
      transaction.oncomplete = () => { db.close(); resolve(result); };
      transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error('棋谱数据库事务已中断')); };
      action(transaction, value => { result = value; });
    } catch (error) {
      try { tx?.abort(); } catch { /* The transaction may already be inactive. */ }
      db.close();
      reject(error);
    }
  });
}

export async function listFolders(): Promise<RecordFolder[]> {
  const folders = await transact<RecordFolder[]>('folders', 'readonly', (tx, done) => {
    const request = tx.objectStore('folders').getAll();
    request.onsuccess = () => done(request.result);
  });
  return sortFolders(folders);
}

export async function createFolder(name: string): Promise<RecordFolder> {
  const folder = folderFromName(name);
  await transact('folders', 'readwrite', tx => { tx.objectStore('folders').put(folder); });
  return folder;
}

export async function deleteFolder(id: string) {
  if (!id) return;
  await transact([...recordStores, 'folders'], 'readwrite', tx => {
    tx.objectStore('folders').delete(id);
    const records = tx.objectStore('records');
    const cursorRequest = tx.objectStore('summaries').index('byFolder').openKeyCursor(id);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      const read = records.get(cursor.primaryKey);
      read.onsuccess = () => {
        const moved: SavedRecord = { ...read.result, folderId: null };
        records.put(moved);
        indexSummary(tx, moved);
        cursor.continue();
      };
    };
  });
}

function indexSummary(tx: IDBTransaction, { body: _body, ...summary }: SavedRecord) {
  tx.objectStore('summaries').put({ ...summary, folderId: summary.folderId ?? '' });
}

// Resolve each explicit destination once inside the write transaction. A stale
// import or edit targeting a deleted folder then lands in the unfiled collection.
function writeRecords<T>(records: readonly SavedRecord[],
  action: (tx: IDBTransaction, rows: readonly SavedRecord[], done: (value: T) => void) => void) {
  return transact<T>([...recordStores, 'folders'], 'readwrite', (tx, done) => {
    const ids = new Set<string>();
    for (const record of records) if (record.folderId) ids.add(record.folderId);
    if (!ids.size) return action(tx, records, done);
    const missing = new Set<string>();
    let pending = ids.size;
    for (const id of ids) {
      const lookup = tx.objectStore('folders').getKey(id);
      lookup.onsuccess = () => {
        if (lookup.result === undefined) missing.add(id);
        if (--pending === 0) {
          const rows = missing.size ? records.map(record =>
            record.folderId && missing.has(record.folderId) ? { ...record, folderId: null } : record) : records;
          action(tx, rows, done);
        }
      };
    }
  });
}

export async function saveRecord(record: SavedRecord, expectedBody?: string | null) {
  if (expectedBody === null) {
    if (!await insertRecordIfAbsent(record)) throw recordChangedError();
    return;
  }
  const saved = await writeRecords<boolean>([record], (tx, [record], done) => {
    const put = (folderId: string | null) => {
      const entry = { ...record, folderId };
      tx.objectStore('records').put(entry);
      indexSummary(tx, entry);
      done(true);
    };
    if (expectedBody !== undefined) {
      const current = tx.objectStore('records').get(record.id);
      current.onsuccess = () => {
        const entry: SavedRecord | undefined = current.result;
        if (entry?.body !== expectedBody) return done(false);
        put(record.folderId !== undefined ? record.folderId : entry.folderId ?? null);
      };
      return;
    }
    if (record.folderId !== undefined) return put(record.folderId);
    const current = tx.objectStore('summaries').get(record.id);
    current.onsuccess = () => put(current.result?.folderId || null);
  });
  if (!saved) throw recordChangedError();
}

export async function insertRecordIfAbsent(record: SavedRecord): Promise<boolean> {
  return (await insertRecordsIfAbsent([record])) === 1;
}

function insertBatch(tx: IDBTransaction, rows: readonly SavedRecord[], done: (count: number) => void) {
  const store = tx.objectStore('records');
  let inserted = 0;
  done(inserted);
  for (const record of rows) {
    const add = store.add(record);
    add.onsuccess = () => {
      indexSummary(tx, record);
      done(++inserted);
    };
    add.onerror = event => {
      if (add.error?.name === 'ConstraintError') event.preventDefault();
    };
  }
}

export async function insertRecordsIfAbsent(records: readonly SavedRecord[]): Promise<number> {
  if (!records.length) return 0;
  return writeRecords<number>(records, insertBatch);
}

export function insertArchiveRecords(folderId: string | null, select: SelectArchiveRows) {
  return transact<number>([...recordStores, 'folders'], 'readwrite', (tx, done) => {
    const index = tx.objectStore('summaries').index('byFolder');
    function insertInto(destination: string | null) {
      const root = index.getAllKeys('');
      root.onsuccess = () => {
        const unfiled = root.result.map(String);
        if (!destination) return insertBatch(tx, select(null, unfiled, unfiled), done);
        const current = index.getAllKeys(destination);
        current.onsuccess = () => insertBatch(tx, select(destination, current.result.map(String), unfiled), done);
      };
    }
    if (!folderId) return insertInto(null);
    const folder = tx.objectStore('folders').getKey(folderId);
    folder.onsuccess = () => insertInto(folder.result === undefined ? null : folderId);
  });
}

export async function listRecords(folderId?: string | null): Promise<RecordSummary[]> {
  const entries = await transact<RecordSummary[]>('summaries', 'readonly', (tx, done) => {
    const summaries = tx.objectStore('summaries');
    const request = folderId === undefined ? summaries.getAll() : summaries.index('byFolder').getAll(folderId ?? '');
    request.onsuccess = () => done(request.result);
  });
  return entries.map(entry => ({ ...entry, title: normalizedRecordTitle(entry), folderId: entry.folderId || null })).sort((a, b) => b.saved - a.saved);
}

export async function loadRecord(id: string): Promise<SavedRecord | null> {
  return transact('records', 'readonly', (tx, done) => {
    const request = tx.objectStore('records').get(id);
    request.onsuccess = () => {
      const record: SavedRecord | null = request.result ?? null;
      done(record ? { ...record, title: normalizedRecordTitle(record) } : null);
    };
  });
}

export async function deleteRecord(id: string) {
  await transact(recordStores, 'readwrite', tx => {
    tx.objectStore('summaries').delete(id);
    tx.objectStore('records').delete(id);
  });
}

export async function deleteRecords(ids: readonly string[], folderId: string | null): Promise<number> {
  if (!ids.length) return 0;
  const selected = new Set(ids);
  return transact<number>(recordStores, 'readwrite', (tx, done) => {
    const summaries = tx.objectStore('summaries');
    const records = tx.objectStore('records');
    // Recheck the folder inside the transaction without reading any game bodies.
    const keys = summaries.index('byFolder').getAllKeys(folderId ?? '');
    keys.onsuccess = () => {
      let removed = 0;
      for (const id of keys.result) {
        if (typeof id !== 'string' || !selected.has(id)) continue;
        summaries.delete(id);
        records.delete(id);
        removed++;
      }
      done(removed);
    };
  });
}
