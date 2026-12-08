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
  const url = URL.createObjectURL(new Blob([exportPgn(body, title)], { type: 'application/x-chess-pgn;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'xiangqi-record.pgn';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
