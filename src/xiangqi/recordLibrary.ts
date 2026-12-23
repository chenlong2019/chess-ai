import AsyncStorage from '@react-native-async-storage/async-storage';
import { deleteDatabaseAsync, openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { folderFromName, normalizedRecordTitle, recordChangedError, sortFolders, type RecordFolder, type RecordSummary, type SavedRecord, type SelectArchiveRows } from './recordLibrary.types';

const legacyDbName = 'xiangqi-records.db';
const scopeKey = 'xiangqi.record-scope';
const legacyClaimKey = 'xiangqi.records.legacy-claimed';
let activeScope: string | undefined;
let connection: { scope: string; db: Promise<SQLiteDatabase> } | undefined;
let legacyClaim: Promise<void> | undefined;

export function setRecordLibraryScope(scope: string | null) {
  const next = scope?.trim() || '';
  if (next === activeScope) return;
  activeScope = next;
  if (connection) {
    const previous = connection;
    connection = undefined;
    void previous.db.then(db => db.closeAsync()).catch(() => {});
  }
  void (next ? AsyncStorage.setItem(scopeKey, next) : AsyncStorage.removeItem(scopeKey)).catch(() => {});
}

export async function getRecordLibraryScope() {
  if (activeScope !== undefined) return activeScope;
  const stored = await AsyncStorage.getItem(scopeKey).catch(() => null);
  // Login or logout during the read takes precedence over a cached identity.
  activeScope ??= stored?.trim() || '';
  return activeScope;
}

function databaseName(scope: string) {
  return scope ? `xiangqi-records-${scope}.db` : legacyDbName;
}

async function open(name: string) {
  const db = await openDatabaseAsync(name);
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS record_folders (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, saved INTEGER, title TEXT, plies INTEGER, body TEXT, metadata TEXT, folderId TEXT);
  `);
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(records)');
  if (!columns.some(column => column.name === 'metadata')) await db.execAsync('ALTER TABLE records ADD COLUMN metadata TEXT');
  if (!columns.some(column => column.name === 'folderId')) await db.execAsync('ALTER TABLE records ADD COLUMN folderId TEXT');
  await db.execAsync('CREATE INDEX IF NOT EXISTS records_folder_saved ON records(folderId, saved DESC)');
  return db;
}

async function claimLegacyRecords(scope: string, target: SQLiteDatabase) {
  if (legacyClaim) {
    await legacyClaim;
    return;
  }
  legacyClaim = (async () => {
    try {
      if ((await AsyncStorage.getItem(legacyClaimKey)) === '1') return;
    } catch { /* Storage may be unavailable; the legacy database is still safe to inspect. */ }
    const legacy = await open(legacyDbName);
    let records: Record<string, unknown>[] = [], folders: Record<string, unknown>[] = [];
    try {
      records = await legacy.getAllAsync<Record<string, unknown>>(
        'SELECT id, saved, title, plies, body, metadata, folderId FROM records');
      folders = await legacy.getAllAsync<Record<string, unknown>>('SELECT id, name FROM record_folders');
    } finally {
      await legacy.closeAsync();
    }
    if (records.length || folders.length) {
      await target.withExclusiveTransactionAsync(async tx => {
        for (const folder of folders) {
          await tx.runAsync('INSERT OR REPLACE INTO record_folders (id, name) VALUES (?, ?)', folder.id as string, folder.name as string);
        }
        for (const record of records) {
          await tx.runAsync(
            'INSERT OR REPLACE INTO records (id, saved, title, plies, body, metadata, folderId) VALUES (?, ?, ?, ?, ?, ?, ?)',
            record.id as string, record.saved as number, record.title as string, record.plies as number,
            record.body as string, (record.metadata as string | null) ?? null, (record.folderId as string | null) ?? null,
          );
        }
      });
    }
    try { await deleteDatabaseAsync(legacyDbName); } catch { /* A blocked cleanup must not expose legacy data to other accounts. */ }
    try { await AsyncStorage.setItem(legacyClaimKey, '1'); } catch { /* The legacy store is removed; next launch will verify again. */ }
  })().finally(() => { legacyClaim = undefined; });
  await legacyClaim;
}

async function database() {
  const scope = await getRecordLibraryScope();
  if (connection?.scope === scope) {
    return connection.db.catch(error => {
      if (connection?.scope === scope) connection = undefined;
      throw error;
    });
  }
  if (connection) {
    const previous = connection;
    connection = undefined;
    void previous.db.then(db => db.closeAsync()).catch(() => {});
  }
  const db = open(databaseName(scope));
  connection = { scope, db };
  if (scope) {
    try {
      await claimLegacyRecords(scope, await db);
    } catch (error) {
      if (connection?.scope === scope) connection = undefined;
      await db.catch(() => {});
      throw error;
    }
  }
  return db;
}

// A large import owns a separate SQLite write transaction. Queue other writes so
// a simultaneous annotation save waits for it instead of failing with SQLITE_BUSY.
let pendingWrites: Promise<unknown> = Promise.resolve();
function write<T>(action: (db: SQLiteDatabase) => Promise<T>) {
  const result = pendingWrites.then(database).then(action);
  pendingWrites = result.catch(() => {});
  return result;
}

export function listFolders(): Promise<RecordFolder[]> {
  return database().then(db => db.getAllAsync<RecordFolder>('SELECT id, name FROM record_folders')).then(sortFolders);
}

export async function createFolder(name: string): Promise<RecordFolder> {
  const folder = folderFromName(name);
  await write(db => db.runAsync('INSERT INTO record_folders (id, name) VALUES (?, ?) ON CONFLICT(id) DO NOTHING', folder.id, folder.name));
  return folder;
}

export async function deleteFolder(id: string) {
  if (!id) return;
  await write(db => db.withExclusiveTransactionAsync(async tx => {
    await tx.runAsync('UPDATE records SET folderId = NULL WHERE folderId = ?', id);
    await tx.runAsync('DELETE FROM record_folders WHERE id = ?', id);
  }));
}

const insertColumns = 'INSERT INTO records (id, saved, title, plies, body, metadata, folderId) ';
const insertSql = insertColumns + 'VALUES ';
// A destination selected before its folder was deleted resolves to the unfiled collection.
const valueFields = '?, ?, ?, ?, ?, ?, (SELECT id FROM record_folders WHERE id = ?)';
const placeholders = '(' + valueFields + ')';
const skipDuplicate = ' ON CONFLICT(id) DO NOTHING';
function values({ id, saved, title, plies, body, folderId, ...metadata }: SavedRecord) {
  return [id, saved, title, plies, body, JSON.stringify(metadata), folderId ?? null];
}

export async function saveRecord(record: SavedRecord, expectedBody?: string | null) {
  if (expectedBody === null) {
    if (!await insertRecordIfAbsent(record)) throw recordChangedError();
    return;
  }
  const entries = values(record);
  // The SELECT produces no input row if a concurrent save or deletion won.
  const insert = expectedBody === undefined ? insertSql + placeholders :
    insertColumns + 'SELECT ' + valueFields + ' FROM records WHERE id = ? AND body = ?';
  if (expectedBody !== undefined) entries.push(record.id, expectedBody);
  const result = await write(db => db.runAsync(insert + `
    ON CONFLICT(id) DO UPDATE SET saved=excluded.saved, title=excluded.title, plies=excluded.plies,
      body=excluded.body, metadata=excluded.metadata, folderId=CASE WHEN ? THEN excluded.folderId ELSE records.folderId END
  `, [...entries, Number(record.folderId !== undefined)]));
  if (!result.changes) throw recordChangedError();
}

export async function insertRecordIfAbsent(record: SavedRecord): Promise<boolean> {
  const result = await write(db => db.runAsync(insertSql + placeholders + skipDuplicate, values(record)));
  return result.changes === 1;
}

// Keep each statement below even SQLite builds with a 999-variable limit.
const perStatement = 100;
async function insertBatch(db: SQLiteDatabase, records: readonly SavedRecord[]) {
  let inserted = 0;
  for (let offset = 0; offset < records.length; offset += perStatement) {
    const rows = records.slice(offset, offset + perStatement);
    inserted += (await db.runAsync(insertSql + rows.map(() => placeholders).join(',') + skipDuplicate, rows.flatMap(values))).changes;
  }
  return inserted;
}

export async function insertRecordsIfAbsent(records: readonly SavedRecord[]): Promise<number> {
  if (!records.length) return 0;
  return write(async db => {
    if (records.length <= perStatement) return insertBatch(db, records);
    let inserted = 0;
    await db.withExclusiveTransactionAsync(async tx => {
      inserted = await insertBatch(tx, records);
    });
    return inserted;
  });
}

export function insertArchiveRecords(folderId: string | null, select: SelectArchiveRows) {
  return write(async db => {
    let inserted = 0;
    await db.withExclusiveTransactionAsync(async tx => {
      const folder = folderId && await tx.getFirstAsync<{ id: string }>('SELECT id FROM record_folders WHERE id = ?', folderId);
      const destination = folder ? folder.id : null;
      const ids = async (id: string | null) => (await tx.getAllAsync<{ id: string }>(
        'SELECT id FROM records WHERE folderId IS ?', id)).map(row => row.id);
      const unfiled = await ids(null);
      const current = destination ? await ids(destination) : unfiled;
      inserted = await insertBatch(tx, select(destination, current, unfiled));
    });
    return inserted;
  });
}

type Stored<T> = T & { metadata: string | null };
function unpack<T extends RecordSummary>({ metadata, ...row }: Stored<T>): T {
  return { ...(metadata ? JSON.parse(metadata) : {}), ...row };
}

export async function listRecords(folderId?: string | null): Promise<RecordSummary[]> {
  const db = await database();
  const select = 'SELECT id, saved, title, plies, metadata, folderId FROM records';
  const order = ' ORDER BY saved DESC';
  const rows = folderId === undefined
    ? await db.getAllAsync<Stored<RecordSummary>>(select + order)
    : await db.getAllAsync<Stored<RecordSummary>>(select + ' WHERE folderId IS ?' + order, folderId);
  return rows.map(row => {
    const entry = unpack<RecordSummary>(row);
    return { ...entry, title: normalizedRecordTitle(entry) };
  });
}

export async function loadRecord(id: string): Promise<SavedRecord | null> {
  const row = await (await database()).getFirstAsync<Stored<SavedRecord>>('SELECT * FROM records WHERE id = ?', id);
  if (!row) return null;
  const record = unpack<SavedRecord>(row);
  return { ...record, title: normalizedRecordTitle(record) };
}

export async function deleteRecord(id: string) {
  await write(db => db.runAsync('DELETE FROM records WHERE id = ?', id));
}

export async function deleteRecords(ids: readonly string[], folderId: string | null): Promise<number> {
  const unique = [...new Set(ids)];
  if (!unique.length) return 0;
  return write(async db => {
    let removed = 0;
    await db.withExclusiveTransactionAsync(async tx => {
      for (let offset = 0; offset < unique.length; offset += perStatement) {
        const batch = unique.slice(offset, offset + perStatement);
        // Match unfiled rows as in the web index and let SQLite use the id index
        // instead of scanning the entire folder for each batch.
        const sql = `DELETE FROM records WHERE COALESCE(folderId, '') = ? AND id IN (${batch.map(() => '?').join(',')})`;
        removed += (await tx.runAsync(sql, [folderId ?? '', ...batch])).changes;
      }
    });
    return removed;
  });
}
