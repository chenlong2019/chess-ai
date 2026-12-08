export interface RecordSummary {
  id: string;
  folderId?: string | null;
  saved: number;
  title: string;
  plies: number;
  result?: '胜利' | '失败' | '和棋' | '已结束' | '进行中';
  player?: string;
  level?: number;
  started?: number;
}
export interface SavedRecord extends RecordSummary {
  body: string;
}

// Called inside the storage write transaction, after resolving the destination.
// Folder deletion can leave multiple separately annotated copies in unfiled.
export type SelectArchiveRows = (destination: string | null, currentIds: readonly string[],
  unfiledIds: readonly string[]) => SavedRecord[];

export function recordChangedError() {
  return Object.assign(new Error('棋谱已更改，请重新载入后再试'), { code: 'RECORD_CHANGED' });
}

export interface RecordFolder {
  id: string;
  name: string;
}

export function folderFromName(input: string): RecordFolder {
  const name = input.trim().normalize('NFC');
  if (!name) throw new Error('请输入目录名称');
  // These IDs also travel through Expo Router, which decodes route parameters.
  const codePoints = Array.from(name, letter => letter.codePointAt(0)!.toString(16));
  return { id: 'folder-' + codePoints.join('-'), name };
}

export function sortFolders(folders: RecordFolder[]) {
  return folders.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}
