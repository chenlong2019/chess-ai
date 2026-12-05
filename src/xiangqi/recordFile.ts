import { getDocumentAsync } from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';

export async function readRecordFile() {
  const result = await getDocumentAsync({ copyToCacheDirectory: true });
  if (result.canceled) return null;
  const file = new File(result.assets[0].uri);
  if (file.size > 512000) throw new Error('棋谱文件过大');
  return file.text();
}

export async function writeRecordFile(text: string) {
  const file = new File(Paths.cache, 'xiangqi-record.json');
  file.create({ overwrite: true });
  file.write(text);
  await shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: '导出棋谱' });
}
