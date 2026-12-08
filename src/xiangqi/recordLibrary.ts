import { openDatabaseAsync } from 'expo-sqlite';
import type { RecordSummary, SavedRecord } from './recordLibrary.types';

async function open() {
  const db = await openDatabaseAsync('xiangqi-records.db');
  await db.execAsync('CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, saved INTEGER, title TEXT, plies INTEGER, body TEXT)');
  const columns = await db.getAllAsync<{name:string}>('PRAGMA table_info(records)');
  if (!columns.some(column => column.name === 'metadata')) await db.execAsync('ALTER TABLE records ADD COLUMN metadata TEXT');
  return db;
}
let connection: ReturnType<typeof open> | undefined;
function database() {
  return connection ??= open().catch(error => { connection = undefined; throw error; });
}
export async function saveRecord({ id, saved, title, plies, body, ...metadata }: SavedRecord) {
  await (await database()).runAsync('INSERT OR REPLACE INTO records (id,saved,title,plies,body,metadata) VALUES (?, ?, ?, ?, ?, ?)', id, saved, title, plies, body, JSON.stringify(metadata));
}
export async function listRecords() {
  const rows = await (await database()).getAllAsync<RecordSummary & {metadata:string|null}>('SELECT id, saved, title, plies, metadata FROM records ORDER BY saved DESC');
  return rows.map(({metadata,...row})=>({...row,...(metadata ? JSON.parse(metadata) : {})})) as RecordSummary[];
}
export async function loadRecord(id: string) {
  const row = await (await database()).getFirstAsync<SavedRecord & {metadata:string|null}>('SELECT * FROM records WHERE id = ?', id);
  if (!row) return null;
  const { metadata, ...record } = row;
  return { ...(metadata ? JSON.parse(metadata) : {}), ...record } as SavedRecord;
}

export async function deleteRecord(id: string) {
  await (await database()).runAsync('DELETE FROM records WHERE id = ?', id);
}
