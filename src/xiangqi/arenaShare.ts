import type { SavedRecord } from './recordLibrary.types';

// The in-app arena only accepts its own report and game filenames, never paths or URLs.
export const maxArenaBytes = 16 * 1024 * 1024;
const maxEncoded = 4 * Math.ceil(maxArenaBytes / 3);
const extensionTypes = {
  json: 'application/json', md: 'text/markdown', pgn: 'application/x-chess-pgn', zip: 'application/zip',
};
const names = /^(?:game-\d{3}-(?:A-vs-B|B-vs-A)\.(?:pgn|json)|xiangqi-games(?:-第\d{1,3}-\d{1,3}局)?\.zip|xiangqi-arena-report(?:-\d{1,3}-\d{1,3})?\.(?:json|md))$/;

export function arenaSharePayload(message: string) {
  if (message.length > maxEncoded + 200) return;
  let data: {type?:unknown; filename?:unknown; base64?:unknown} | null;
  try { data = JSON.parse(message); } catch { return; }
  if (data?.type !== 'arena-export' || typeof data.filename !== 'string' || !names.test(data.filename)) return;
  const {base64, filename} = data;
  if (typeof base64 !== 'string' || !base64.length || base64.length > maxEncoded || base64.length % 4 ||
      /[^A-Za-z0-9+/=]/.test(base64)) return;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if (base64.indexOf('=') !== (padding ? base64.length - padding : -1)) return;
  if (base64.length / 4 * 3 - padding > maxArenaBytes) return;
  const ext = filename.split('.').pop() as keyof typeof extensionTypes;
  return {filename, base64, mimeType: extensionTypes[ext]};
}

export function arenaNativeSavePayload(message: string): SavedRecord | undefined {
  if (message.length > maxArenaBytes * 2 + 1024) return;
  let data: { type?: unknown; record?: Partial<SavedRecord> } | null;
  try { data = JSON.parse(message); } catch { return; }
  const record = data?.record;
  if (data?.type !== 'arena-save' || !record || typeof record !== 'object') return;
  const { id, title, saved, plies, result, body } = record;
  if (typeof id !== 'string' || !/^arena:[A-Za-z0-9:_-]{1,120}$/.test(id)) return;
  if (typeof title !== 'string' || !title.trim() || title.length > 300) return;
  if (typeof saved !== 'number' || !Number.isFinite(saved)) return;
  if (!Number.isInteger(plies) || (plies as number) < 0 || (plies as number) > 5000) return;
  if (!['胜利', '失败', '和棋', '已结束', '进行中'].includes(String(result))) return;
  if (typeof body !== 'string' || !body.trim() || body.length > maxArenaBytes * 2) return;
  return { id, title: title.trim(), saved, plies: plies as number,
    result: result as SavedRecord['result'], body };
}
