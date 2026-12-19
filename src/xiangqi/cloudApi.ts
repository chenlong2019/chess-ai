import type { AccountInfo } from './account.types';

const configuredOrigin = process.env.EXPO_PUBLIC_ARENA_ORIGIN ?? 'https://203.195.197.183';

export const cloudOrigin = configuredOrigin.replace(/\/+$/, '');

export type AccountCapabilities = {
  enabled: boolean;
  authenticated: boolean;
  scope?: string;
  account?: AccountInfo;
  acceptNew: boolean;
  maxThreads: { cpp: number; pikafish: number; js?: number };
  scheduler?: { operator: boolean; domains: string[] };
};

export class CloudApiError extends Error {
  status: number;
  constructor(status: number, message: string, readonly code?: string) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
};

export async function cloudRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method, body, timeoutMs = 12000 } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(cloudOrigin + '/api/v1' + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      credentials: 'include',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Origin: cloudOrigin,
        'X-XQ-Client': 'web',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    if (controller.signal.aborted) throw new CloudApiError(408, '请求超时，请检查网络后重试');
    throw new CloudApiError(503, '无法连接云端服务，请检查网络后重试');
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const message = typeof (data as { message?: unknown } | null)?.message === 'string'
      ? (data as { message: string }).message
      : response.status === 401
        ? '账号或密码错误'
        : response.status === 429
          ? '请求过于频繁，请稍后再试'
          : response.status >= 500
            ? '云端服务暂时不可用'
            : '请求失败，请稍后重试';
    const code = (data as { code?: unknown } | null)?.code;
    throw new CloudApiError(response.status, message, typeof code === 'string' ? code : undefined);
  }
  if (data === null) throw new CloudApiError(503, '云端返回了无法识别的响应');
  return data as T;
}

export function getCapabilities() {
  return cloudRequest<AccountCapabilities>('/capabilities');
}

export async function signIn(username: string, password: string) {
  await cloudRequest<void>('/session', { method: 'POST', body: { username, password } });
}

export async function registerAccount(username: string, password: string, profile: { nickname?: string; avatar?: string | null } = {}) {
  await cloudRequest<void>('/session/register', {
    method: 'POST',
    body: {
      username,
      password,
      ...(profile.nickname?.trim() ? { nickname: profile.nickname.trim() } : {}),
      ...(profile.avatar ? { avatar: profile.avatar } : {}),
    },
  });
}

export async function signOut() {
  await cloudRequest<void>('/session', { method: 'DELETE' });
}

export async function updateAccountProfile(profile: { nickname: string; avatar: string | null }) {
  return cloudRequest<AccountInfo>('/account/profile', {
    method: 'PATCH',
    body: profile,
  });
}

export async function changePassword(currentPassword: string, newPassword: string) {
  await cloudRequest<void>('/account/password', {
    method: 'POST',
    body: { currentPassword, newPassword },
  });
}
