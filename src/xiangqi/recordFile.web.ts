import { exportPgn, maxRecordChars } from './recordFormat';

export async function readRecordFile(): Promise<string | null> {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.pgn,.json,application/x-chess-pgn,application/json';
  const file = await new Promise<File | null>(resolve => {
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return null;
  if (file.size > maxRecordChars * 4) throw new Error('棋谱文件过大');
  return file.text();
}

export async function writeRecordFile(body: string, title?: string) {
  const url = URL.createObjectURL(new Blob([exportPgn(body, title)], { type: 'application/x-chess-pgn;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'xiangqi-record.pgn';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
