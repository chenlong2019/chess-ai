import Constants from 'expo-constants';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface SelfplayGame {
  id: string;
  number: number;
  result: string;
  reason: string;
}

export interface SelfplayBatch {
  id: string;
  planned: number;
  createdAt: string;
  games: SelfplayGame[];
}

const resultLabels: Record<string,string> = { '1-0': '红胜', '0-1': '黑胜', '1/2-1/2': '和棋', '*': '未定' };
export function resultLabel(result: string) {
  return resultLabels[result] ?? result;
}

const addressKey = 'xiangqi.selfplay-service';

export async function getSelfplayServiceUrl() {
  if (Platform.OS !== 'web') {
    const saved = await AsyncStorage.getItem(addressKey);
    if (saved) return saved;
  }
  const configured = process.env.EXPO_PUBLIC_CHESS_RECORDS_URL;
  if (configured) return configured.replace(/\/+$/, '');
  if (Platform.OS === 'web') return `${window.location.protocol}//${window.location.hostname}:8788`;
  if (process.env.EXPO_PUBLIC_CHESS_CPP_URL) {
    const engine = new URL(process.env.EXPO_PUBLIC_CHESS_CPP_URL);
    return `${engine.protocol}//${engine.hostname}:8788`;
  }
  const host = Constants.expoConfig?.hostUri;
  if (host) return `http://${new URL('http://' + host).hostname}:8788`;
  return '';
}

export async function saveSelfplayServiceUrl(value: string) {
  const address = value.trim();
  if (!address) return AsyncStorage.removeItem(addressKey);
  let url: URL;
  try {
    url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password ||
        url.search || url.hash || url.pathname !== '/') throw Error();
  } catch {
    throw new Error('请输入完整的服务地址，例如 http://192.168.1.10:8788');
  }
  await AsyncStorage.setItem(addressKey, url.origin);
}

async function request(path: string, signal?: AbortSignal) {
  const origin = await getSelfplayServiceUrl();
  if (!origin) throw new Error('请设置桌面棋谱服务的地址。');
  const url = origin + '/api/selfplay' + path;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 10000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (response.status === 404) throw new Error('未找到已完成的自对弈棋谱。');
    if (!response.ok) throw new Error(`棋谱服务返回 HTTP ${response.status}`);
    return await response.text();
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError) throw new Error('无法连接自对弈棋谱服务。');
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function listSelfplayBatches(signal?: AbortSignal): Promise<SelfplayBatch[]> {
  return JSON.parse(await request('', signal));
}

export function loadSelfplayRecord(batch: string, game: string, signal?: AbortSignal): Promise<string> {
  return request(`/${encodeURIComponent(batch)}/${encodeURIComponent(game)}`, signal);
}
