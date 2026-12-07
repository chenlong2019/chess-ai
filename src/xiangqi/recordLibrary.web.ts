import type { RecordSummary, SavedRecord } from './recordLibrary.types';

function transact<T>(mode: IDBTransactionMode, action: (tx: IDBTransaction) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('xiangqi-records', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('summaries', { keyPath: 'id' });
      open.result.createObjectStore('records', { keyPath: 'id' });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['records', 'summaries'], mode);
      const request = action(tx);
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
export async function saveRecord(record: SavedRecord) {
  const { body: _body, ...summary } = record;
  await transact('readwrite', tx => {
    tx.objectStore('summaries').put(summary);
    return tx.objectStore('records').put(record);
  });
}
export async function listRecords(): Promise<RecordSummary[]> {
  const entries = await transact<RecordSummary[]>('readonly', tx => tx.objectStore('summaries').getAll());
  return entries.sort((a, b) => b.saved - a.saved);
}
export async function loadRecord(id: string): Promise<SavedRecord | null> {
  return (await transact<SavedRecord | undefined>('readonly', tx => tx.objectStore('records').get(id))) ?? null;
}

export async function deleteRecord(id: string) {
  await transact('readwrite', tx => {
    tx.objectStore('summaries').delete(id);
    return tx.objectStore('records').delete(id);
  });
}
