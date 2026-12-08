import { maxRecordChars } from './recordFormat';

export const maxCblBytes = 32 * 1024 * 1024;

export interface RecordFileInput {
  name: string;
  size: number;
  bytes: () => Promise<Uint8Array>;
  text: () => Promise<string>;
}

export function isCblFile(file: RecordFileInput) {
  return /\.cbl$/i.test(file.name);
}

export async function readSingleRecordFile(file: RecordFileInput) {
  if (isCblFile(file)) throw new Error('请在「我的棋谱」导入 CBL 棋谱集。');
  if (file.size > maxRecordChars * 4) throw new Error('棋谱文件过大');
  return file.text();
}
