import { sendAdmin } from './transport';
export type TransportOptions = {
  accessToken?: string;
  method: string;
  body?: string;
  headers: Record<string, string>;
  signal: AbortSignal;
};
export type Admin = {
  authenticated: true;
  accessToken?: string;
  username: string;
  expiresAt: string;
  scope: string;
  mustChangePassword: boolean;
};
export type UserRow = {
  id: string;
  username: string;
  nickname: string;
  isAdmin: boolean;
  sessions: number;
  activeBatches: number;
};
export const jobStates = {
  running: '运行中',
  queued: '排队中',
  paused: '已暂停',
  stopping: '停止中',
  stopped: '已停止',
  failed: '失败',
  done: '已完成',
};
export type JobRow = {
  id: string;
  username: string;
  kind: 'batch' | 'task';
  name: string;
  type: string;
  status: keyof typeof jobStates;
  createdAt: string;
  completed: number | null;
  total: number | null;
  version: number;
};
export type EventRow = {
  id: string;
  actor: string;
  action: string;
  target: string;
  targetId: string;
  affected: number;
  createdAt: string;
};
export type Page<T> = { total: number; items: T[] };
export type Section = 'users' | 'jobs' | 'events';
export type Operation =
  { action: 'reset'; user: UserRow } | { action: 'stop'; job: JobRow } | { action: 'change' };
export class AdminError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const messageOf = (error: unknown) =>
  error instanceof AdminError ? error.message : '连接失败，请检查网络后重试';
export async function adminRequest<T>(
  path: string,
  options: {
    admin?: Admin;
    body?: unknown;
    method?: 'DELETE';
    signal?: AbortSignal;
    key?: string;
  } = {},
): Promise<T> {
  const { admin, body, method, signal, key } = options;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(cancel, 12000);
  try {
    const result = await sendAdmin(path, {
      accessToken: admin?.accessToken,
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        Accept: 'application/json',
        ...(admin ? { 'X-XQ-Admin-Scope': admin.scope } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      signal: controller.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (result.status === 204) return undefined as T;
    const data = await result.json().catch(() => null);
    if (!result.ok || !data)
      throw new AdminError(
        result.status,
        data?.message || (result.status === 429 ? '操作频繁，请稍后再试' : '管理服务暂不可用，请稍后重试'),
      );
    return data as T;
  } catch (error) {
    if (key && !(error instanceof AdminError))
      throw new AdminError(0, '未收到操作结果，请先刷新列表并查阅操作记录');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}
