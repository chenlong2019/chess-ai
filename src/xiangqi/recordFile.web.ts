import { exportPgn } from './recordFormat';
import { readSingleRecordFile, type RecordFileInput } from './recordFileInput';

export async function pickLibraryFile(includeCbl = true): Promise<RecordFileInput | null> {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = (includeCbl ? '.cbl,' : '') + '.pgn,.json,application/x-chess-pgn,application/json';
  const file = await new Promise<File | null>(resolve => {
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return null;
  return { name: file.name, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()), text: () => file.text() };
}

export async function readRecordFile() {
  const file = await pickLibraryFile(false);
  return file && readSingleRecordFile(file);
}

export async function writeRecordFile(body: string, title?: string) {
  await writeTextFile(exportPgn(body, title), 'xiangqi-record.pgn', 'application/x-chess-pgn', '导出 PGN 棋谱');
}

export async function writeTextFile(text: string, filename: string, mimeType: string, _dialogTitle: string) {
  downloadBlob(new Blob([text], { type: mimeType + ';charset=utf-8' }),filename);
}

export function downloadBlob(blob:Blob, filename:string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
