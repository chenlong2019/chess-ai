import { decodeCbl } from './cbl';
import { insertArchiveRecords } from './recordLibrary';
import type { SavedRecord } from './recordLibrary.types';

// Two independent 32-bit accumulators keep archive IDs stable on Hermes and
// on HTTP LAN pages, where the browser's SubtleCrypto may be unavailable.
function archiveKey(bytes: Uint8Array) {
  let a = 2166136261, b = 5381;
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 16777619);
    b = Math.imul(b, 33) ^ byte;
  }
  return [bytes.length, a >>> 0, b >>> 0].map(n => n.toString(36)).join('-');
}

export async function importCblRecords(bytes: Uint8Array, folderId: string | null,
  onProgress?: (done: number, total: number) => void) {
  const { games, sections = 0 } = decodeCbl(bytes);
  if (!games.length) throw Error('这份 CBL 没有可导入的棋谱');
  const total = games.length;
  onProgress?.(0, total);
  const archive = archiveKey(bytes);
  const saved = Date.now();
  const added = await insertArchiveRecords(folderId, (destination, currentIds, unfiledIds) => {
    // The final two ID fields identify a source game even after a folder is removed.
    const present = new Set(currentIds.filter(id => id.startsWith('cbl:')).map(id => id.slice(id.indexOf(':', 4) + 1)));
    const unfiled = new Set(unfiledIds);
    const records: SavedRecord[] = [];
    for (const [index, game] of games.entries()) {
      const source = `${archive}:${String(index).padStart(8, '0')}`;
      if (present.has(source)) continue;
      const prefix = 'cbl:' + (destination ?? '');
      let id = prefix + ':' + source;
      // Recreating a folder must coexist with every previous copy and its notes.
      for (let copy = 1; unfiled.has(id); copy++) id = `${prefix}~${copy}:${source}`;
      records.push({ id, folderId: destination, saved: saved - index, title: game.title, body: game.body,
        plies: game.plies, result: game.result === '*' ? '进行中' : game.result === '1/2-1/2' ? '和棋' : '已结束' });
    }
    return records;
  });
  onProgress?.(total, total);
  return { total, added, sections };
}
