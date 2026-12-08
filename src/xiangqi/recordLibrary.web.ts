import { folderFromName, recordChangedError, sortFolders, type RecordFolder, type RecordSummary, type SavedRecord } from './recordLibrary.types';

const recordStores = ['records', 'summaries'];

function transact<T>(
  stores: string | string[], mode: IDBTransactionMode,
  action: (tx: IDBTransaction, setResult: (value: T) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('xiangqi-records', 2);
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
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(stores, mode);
      let result: T;
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(tx.error ?? new Error('棋谱数据库事务已中断')); };
      try {
        action(tx, value => { result = value; });
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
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

function indexSummary(tx: IDBTransaction, { body: _body, ...summary }: SavedRecord) {
  tx.objectStore('summaries').put({ ...summary, folderId: summary.folderId ?? '' });
}

export async function saveRecord(record: SavedRecord, expectedBody?: string | null) {
  if (expectedBody === null) {
    if (!await insertRecordIfAbsent(record)) throw recordChangedError();
    return;
  }
  const saved = await transact<boolean>(recordStores, 'readwrite', (tx, done) => {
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

export async function insertRecordsIfAbsent(records: readonly SavedRecord[]): Promise<number> {
  if (!records.length) return 0;
  return transact<number>(recordStores, 'readwrite', (tx, done) => {
    const store = tx.objectStore('records');
    let inserted = 0;
    done(inserted);
    for (const record of records) {
      const add = store.add(record);
      add.onsuccess = () => {
        indexSummary(tx, record);
        done(++inserted);
      };
      add.onerror = event => {
        if (add.error?.name === 'ConstraintError') event.preventDefault();
      };
    }
  });
}

export async function listRecords(folderId?: string | null): Promise<RecordSummary[]> {
  const entries = await transact<RecordSummary[]>('summaries', 'readonly', (tx, done) => {
    const summaries = tx.objectStore('summaries');
    const request = folderId === undefined ? summaries.getAll() : summaries.index('byFolder').getAll(folderId ?? '');
    request.onsuccess = () => done(request.result);
  });
  return entries.map(entry => ({ ...entry, folderId: entry.folderId || null })).sort((a, b) => b.saved - a.saved);
}

export async function loadRecord(id: string): Promise<SavedRecord | null> {
  return transact('records', 'readonly', (tx, done) => {
    const request = tx.objectStore('records').get(id);
    request.onsuccess = () => done(request.result ?? null);
  });
}

export async function deleteRecord(id: string) {
  await transact(recordStores, 'readwrite', tx => {
    tx.objectStore('summaries').delete(id);
    tx.objectStore('records').delete(id);
  });
}
