import { getDocumentAsync } from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import { exportPgn } from './recordFormat';
import { readSingleRecordFile, type RecordFileInput } from './recordFileInput';

export async function pickLibraryFile(): Promise<RecordFileInput | null> {
  const result = await getDocumentAsync({ copyToCacheDirectory: true });
  if (result.canceled) return null;
  const asset = result.assets[0];
  const file = new File(asset.uri);
  return { name: asset.name, size: asset.size ?? file.size, bytes: () => file.bytes(), text: () => file.text() };
}

export async function readRecordFile() {
  const file = await pickLibraryFile();
  return file && readSingleRecordFile(file);
}

export async function writeRecordFile(body: string, title?: string) {
  const pgn = exportPgn(body, title);
  const file = new File(Paths.cache, 'xiangqi-record.pgn');
  file.create({ overwrite: true });
  await file.write(pgn);
  await shareAsync(file.uri, { mimeType: 'application/x-chess-pgn', dialogTitle: '导出 PGN 棋谱' });
}
