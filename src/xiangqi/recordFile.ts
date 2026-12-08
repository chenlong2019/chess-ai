import { getDocumentAsync } from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import { exportPgn, maxRecordChars } from './recordFormat';

export async function readRecordFile() {
  const result = await getDocumentAsync({ copyToCacheDirectory: true });
  if (result.canceled) return null;
  const file = new File(result.assets[0].uri);
  if (file.size > maxRecordChars * 4) throw new Error('棋谱文件过大');
  return file.text();
}

export async function writeRecordFile(body: string, title?: string) {
  const pgn = exportPgn(body, title);
  const file = new File(Paths.cache, 'xiangqi-record.pgn');
  file.create({ overwrite: true });
  await file.write(pgn);
  await shareAsync(file.uri, { mimeType: 'application/x-chess-pgn', dialogTitle: '导出 PGN 棋谱' });
}
