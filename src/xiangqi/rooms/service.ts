/**
 * 房间服务的 REST 客户端与地址解析。
 *
 * 服务跑在局域网某台机器上（services/rooms），App 只需要知道 origin：
 *   - Web：默认取页面主机名 + :8083，浏览器里换机器访问会自动跟着变
 *   - 真机：默认取 Expo 开发服务器的主机名 + :8083（同一个开发机）
 * 都允许在界面上手填覆盖，覆盖值存在 AsyncStorage。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import {
  protocolVersion, rulesVersion, type Activation, type ArchivedGame, type GuestSession,
  type LookupView, type RoomSettings,
} from './protocol';

export const defaultPort = 8083;
const originKey = 'xiangqi.rooms.origin';
const guestKey = (origin: string) => `xiangqi.rooms.guest.${origin}`;
const memberKey = 'xiangqi.rooms.member';
const settingsKey = 'xiangqi.rooms.settings';

export class RoomsError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function guessHost() {
  if (Platform.OS === 'web' && typeof location !== 'undefined' && location.hostname) return location.hostname;
  // hostUri 形如 "192.168.140.28:8081"；拆分后只留主机名。
  const uri = Constants.expoConfig?.hostUri ?? '';
  const host = uri.split('/')[0]?.split(':')[0];
  return host || 'localhost';
}

export function guessOrigin() {
  return `http://${guessHost()}:${defaultPort}`;
}

/** 用户填的地址可能只写了主机名或带了斜杠，统一成 origin。 */
export function normalizeOrigin(input: string) {
  const text = input.trim().replace(/\/+$/, '');
  if (!text) return '';
  const withScheme = /^[a-z]+:\/\//i.test(text) ? text : `http://${text}`;
  try {
    const url = new URL(withScheme);
    if (!url.port && (url.protocol === 'http:' || url.protocol === 'ws:')) url.port = String(defaultPort);
    return url.origin;
  } catch { return ''; }
}

export async function readOrigin() {
  const saved = await AsyncStorage.getItem(originKey).catch(() => null);
  return normalizeOrigin(saved ?? '') || guessOrigin();
}

export async function saveOrigin(origin: string) {
  await AsyncStorage.setItem(originKey, origin).catch(() => {});
}

/** 客人身份只在一台服务上有效，因此按 origin 分开缓存。 */
export async function readGuest(origin: string): Promise<GuestSession | null> {
  const raw = await AsyncStorage.getItem(guestKey(origin)).catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as GuestSession;
    return parsed.token && parsed.expiresAt > Date.now() + 60_000 ? parsed : null;
  } catch { return null; }
}

export const saveGuest = (origin: string, session: GuestSession) =>
  AsyncStorage.setItem(guestKey(origin), JSON.stringify(session)).catch(() => {});

/** 断线/切后台后重新进入房间所需的凭证，只在 30 秒保护期内有效。 */
export interface StoredSeat {
  origin: string; roomId: string; code: string; memberId: string;
  resumeToken: string; savedAt: number; gameId?: string;
}

export async function readSeat(): Promise<StoredSeat | null> {
  const raw = await AsyncStorage.getItem(memberKey).catch(() => null);
  if (!raw) return null;
  try { return JSON.parse(raw) as StoredSeat; } catch { return null; }
}

export const saveSeat = (seat: StoredSeat) => AsyncStorage.setItem(memberKey, JSON.stringify(seat)).catch(() => {});
export const clearSeat = () => AsyncStorage.removeItem(memberKey).catch(() => {});

export async function readSettings(fallback: RoomSettings): Promise<RoomSettings> {
  const raw = await AsyncStorage.getItem(settingsKey).catch(() => null);
  if (!raw) return fallback;
  try { return { ...fallback, ...JSON.parse(raw) } as RoomSettings; } catch { return fallback; }
}

export const saveSettings = (settings: RoomSettings) =>
  AsyncStorage.setItem(settingsKey, JSON.stringify(settings)).catch(() => {});

export const requestId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

interface RequestOptions { token?: string; timeoutMs?: number; signal?: AbortSignal }

export class RoomsService {
  readonly origin: string;

  constructor(origin: string) {
    this.origin = normalizeOrigin(origin) || origin;
  }

  get wsOrigin() {
    return this.origin.replace(/^http/i, 'ws');
  }

  playUrl(token: string) {
    return `${this.wsOrigin}/play?token=${encodeURIComponent(token)}`;
  }

  private async call<T>(path: string, init: { method: 'GET' | 'POST'; body?: unknown } & RequestOptions): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 8000);
    let response: Response;
    try {
      response = await fetch(`${this.origin}${path}`, {
        method: init.method,
        headers: {
          'content-type': 'application/json',
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: init.signal ?? controller.signal,
      });
    } catch {
      throw new RoomsError('NETWORK');
    } finally { clearTimeout(timer); }
    const text = await response.text();
    let data: unknown = undefined;
    try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
    if (!response.ok) {
      const code = (data as { error?: string } | undefined)?.error ?? 'NETWORK';
      throw new RoomsError(code, response.status);
    }
    return data as T;
  }

  health() {
    return this.call<{ ok: boolean; protocolVersion: number; rulesVersion: number }>('/health', { method: 'GET', timeoutMs: 4000 });
  }

  /** 会话 token 是 15 分钟滑动有效期；过期的凭证直接丢弃重新签一个。 */
  async guest(nickname?: string, reuse?: GuestSession | null) {
    if (reuse && reuse.expiresAt > Date.now() + 60_000) return reuse;
    const session = await this.call<GuestSession & { protocolVersion: number; rulesVersion: number }>('/guests', {
      method: 'POST', body: nickname ? { nickname } : {},
    });
    if (session.protocolVersion !== protocolVersion || session.rulesVersion !== rulesVersion) {
      throw new RoomsError('VERSION_MISMATCH');
    }
    await saveGuest(this.origin, session);
    return session;
  }

  createRoom(token: string, settings: RoomSettings, id = requestId()) {
    return this.call<Activation>('/rooms', { method: 'POST', token, body: { settings, requestId: id } });
  }

  lookup(token: string, query: { code?: string } | { roomId: string; invite: string; code?: string }) {
    return this.call<LookupView>('/rooms/lookup', { method: 'POST', token, body: { mode: 'online', ...query } });
  }

  archive(gameId: string, readToken: string) {
    return this.call<ArchivedGame>(`/games/${encodeURIComponent(gameId)}`, {
      method: 'GET', token: readToken, timeoutMs: 10_000,
    });
  }
}
