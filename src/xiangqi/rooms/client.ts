/**
 * WebSocket 传输层。
 *
 * 只负责「一条连接」的开合与消息收发；重连策略、请求配对、状态机
 * 都在 session.ts，这样传输层可以被测试替身直接替换。
 */

export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onclose: ((event?: { code: number }) => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type SocketFactory = (url: string, protocols?: string[]) => SocketLike;

export const openState = 1;

export const browserSocket: SocketFactory = (url, protocols) => new WebSocket(url, protocols) as unknown as SocketLike;

/** 连接阶段失败要比 fetch 更容易超时，单独给 6 秒上限。 */
export function openSocket(factory: SocketFactory, { url, protocols }: { url: string; protocols?: string[] }, timeoutMs = 6000) {
  return new Promise<SocketLike>((resolve, reject) => {
    let socket: SocketLike;
    try { socket = factory(url, protocols); }
    catch { reject(new Error('NETWORK')); return; }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch { /* 关闭一只还没连上的 socket 可能抛错 */ }
      reject(new Error('TIMEOUT'));
    }, timeoutMs);
    socket.onopen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    };
    socket.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('NETWORK'));
    };
    socket.onclose = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('NETWORK'));
    };
  });
}

export function decodeMessage(raw: unknown): Record<string, unknown> | null {
  const text = typeof raw === 'string' ? raw : raw instanceof ArrayBuffer ? new TextDecoder().decode(raw) : '';
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export const asText = (value: unknown) => (typeof value === 'string' ? value : '');
export const asNumber = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
export const asFlag = (value: unknown) => value === true;
export const asList = <T>(value: unknown) => (Array.isArray(value) ? value as T[] : []);
export const asRecord = (value: unknown): Record<string, unknown> =>
  (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
