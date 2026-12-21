/** 公网只访问游戏后台；手填地址、访客身份及本地席位仅供局域网使用。 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { cloudOrigin } from '../cloudApi';
import {
  protocolVersion, rulesVersion, type Activation, type RoomArchive, type RoomVariant, type GuestSession,
  type LookupView, type Role, type RoomPage, type RoomSettings,
} from './protocol';

export const defaultPort = 8083;
const originKey = 'xiangqi.rooms.origin';
const guestKey = (origin: string) => `xiangqi.rooms.guest.${origin}`;
const memberKey = (origin: string) => `xiangqi.rooms.member.${origin}`;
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
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return '';
    if (!url.port && url.protocol === 'http:') url.port = String(defaultPort);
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

/** 公网席位通过已登录的 /session 恢复，无需落盘。 */
export interface StoredSeat {
  origin: string; roomId: string; code: string; memberId: string;
  resumeToken: string; savedAt: number; gameId?: string; invite?: string; pendingApplications?: number;
}

async function readSeat(origin: string, memberId: string): Promise<StoredSeat | null> {
  const raw = await AsyncStorage.getItem(memberKey(origin)).catch(() => null);
  if (!raw) return null;
  try {
    const seat = JSON.parse(raw) as StoredSeat;
    return seat.origin === origin && seat.memberId === memberId ? seat : null;
  } catch { return null; }
}

export type RoomIdentity = Pick<GuestSession, 'guestId' | 'nickname'> & { seat?: StoredSeat | null };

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
  readonly lan: boolean;
  readonly variant: RoomVariant;
  supportsLobby = false;
  supportsApplicationWatch = false;
  legacyJieqi = false;
  private scope?: string;
  private guestToken?: string;

  constructor(lanOrigin?: string, variant: RoomVariant = 'xiangqi') {
    this.lan = lanOrigin !== undefined;
    this.variant = variant;
    if (this.lan && variant === 'jieqi') throw new RoomsError('BAD_MODE');
    this.origin = lanOrigin ?? (Platform.OS === 'web' && typeof location !== 'undefined' ? location.origin : cloudOrigin);
  }

  saveSeat(seat: StoredSeat | null) {
    if (!this.lan) return;
    const key = memberKey(this.origin);
    return (seat ? AsyncStorage.setItem(key, JSON.stringify(seat)) : AsyncStorage.removeItem(key)).catch(() => {});
  }

  async socket(signal?: AbortSignal) {
    const ws = this.origin.replace(/^http/i, 'ws');
    if (this.lan) return { url: `${ws}/play?token=${encodeURIComponent(this.guestToken ?? '')}` };
    const { ticket } = await this.call<{ ticket: string }>('/tickets', { method: 'POST', body: {}, signal });
    if (!/^[\w-]{43}$/.test(ticket)) throw new RoomsError('BAD_JSON');
    return { url: `${ws}/api/v1/rooms/play`, protocols: ['xq-rooms-v1', ticket] };
  }

  private async call<T>(path: string, init: { method: 'GET' | 'POST'; body?: unknown } & RequestOptions): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (init.signal?.aborted) throw new RoomsError('CLOSED');
    init.signal?.addEventListener('abort', abort);
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 8000);
    let response: Response;
    try {
      const token = init.token ?? this.guestToken;
      const variant = this.variant === 'jieqi' ? `${path.includes('?') ? '&' : '?'}variant=jieqi` : '';
      response = await fetch(`${this.origin}${this.lan ? '' : '/api/v1/rooms'}${path}${variant}`, {
        method: init.method,
        credentials: this.lan ? 'omit' : 'include',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(!this.lan && { 'X-XQ-Client': 'web' }),
          ...(!this.lan && Platform.OS !== 'web' && { Origin: this.origin }),
          ...(this.scope && { 'X-XQ-Scope': this.scope }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: controller.signal,
      });
    } catch {
      throw new RoomsError('NETWORK');
    } finally { clearTimeout(timer); init.signal?.removeEventListener('abort', abort); }
    const text = await response.text();
    let data: unknown = undefined;
    try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
    if (!response.ok) {
      const body = data as { code?: string; error?: string } | undefined;
      const code = body?.code ?? body?.error ?? 'NETWORK';
      throw new RoomsError(code, response.status);
    }
    if (!data || typeof data !== 'object') throw new RoomsError('NO_SERVICE');
    return data as T;
  }

  async identity(signal?: AbortSignal): Promise<RoomIdentity> {
    type Version = { protocolVersion: number; rulesVersion: number; lobbyVersion?: number; applicationWatch?: boolean };
    if (!this.lan) {
      const user = await this.call<RoomIdentity & Version & { scope: string; variant?: RoomVariant; jieqiVersion?: number }>('/session', { method: 'GET', signal });
      if (this.variant === 'jieqi') {
        if (user.variant !== 'jieqi' || (user.jieqiVersion !== 1 && user.jieqiVersion !== 2)) throw new RoomsError('JIEQI_UNAVAILABLE');
        this.legacyJieqi = user.jieqiVersion === 1;
      }
      if (user.protocolVersion !== protocolVersion || user.rulesVersion !== rulesVersion) throw new RoomsError('VERSION_MISMATCH');
      if (!user.scope || !user.guestId || !user.nickname) throw new RoomsError('BAD_JSON');
      this.scope = user.scope;
      this.supportsLobby = user.lobbyVersion === 1;
      this.supportsApplicationWatch = user.applicationWatch === true;
      return { guestId: user.guestId, nickname: user.nickname,
        seat: user.seat && { ...user.seat, origin: this.origin, savedAt: Date.now() } };
    }
    const health = await this.call<Version>('/health', { method: 'GET', timeoutMs: 4000, signal });
    if (health.protocolVersion !== protocolVersion || health.rulesVersion !== rulesVersion) throw new RoomsError('VERSION_MISMATCH');
    this.supportsLobby = health.lobbyVersion === 1;
    this.supportsApplicationWatch = health.applicationWatch === true;
    let guest = await readGuest(this.origin);
    if (!guest) {
      guest = await this.call<GuestSession>('/guests', { method: 'POST', body: {}, signal });
      await saveGuest(this.origin, guest);
    }
    this.guestToken = guest.token;
    return { guestId: guest.guestId, nickname: guest.nickname, seat: await readSeat(this.origin, guest.guestId) };
  }

  private verifyRoom<T extends LookupView>(room: T): T {
    if ((room.variant ?? 'xiangqi') !== this.variant) throw new RoomsError('RULES_MISMATCH');
    return room;
  }

  async createRoom({ listed, allowAI, ...base }: RoomSettings, id = requestId()) {
    const settings = this.supportsLobby ? { ...base, listed, allowAI } : base;
    return this.verifyRoom(await this.call<Activation>(this.lan ? '/rooms' : '', { method: 'POST', body: { settings, requestId: id } }));
  }

  async list(role?: Role, offset = 0, signal?: AbortSignal) {
    const query = new URLSearchParams({ offset: String(offset) });
    if (role) query.set('role', role);
    const page = await this.call<RoomPage>(`${this.lan ? '/rooms' : ''}?${query}`, { method: 'GET', signal });
    for (const room of page.items) this.verifyRoom(room);
    return page;
  }

  async lookup(query: { code?: string } | { roomId: string; invite: string; code?: string }) {
    return this.verifyRoom(await this.call<LookupView>(this.lan ? '/rooms/lookup' : '/lookup', { method: 'POST', body: { mode: 'online', ...query } }));
  }

  async archive(gameId: string, readToken: string) {
    const data = await this.call<RoomArchive>(`/games/${encodeURIComponent(gameId)}`, {
      method: 'GET', token: readToken, timeoutMs: 10_000,
    });
    if (data.gameId !== gameId || (data.variant ?? 'xiangqi') !== this.variant || data.record?.format !== `${this.variant}-record`) {
      throw new RoomsError('BAD_JSON');
    }
    return data;
  }
}
