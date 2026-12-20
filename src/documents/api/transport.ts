import { Platform } from 'react-native';
import type { Admin } from '../../admin/api';
import { sendAdmin } from '../../admin/transport';
import { cloudOrigin } from '../../xiangqi/cloudApi';
import { RoomsError, RoomsService } from '../../xiangqi/rooms/service';
import type { Operation } from './model';
import { describeRequest, displayJson, write, type Prepared } from './request';

const web = Platform.OS === 'web';
export function origin() {
  if (web) return typeof location === 'undefined' ? '' : location.origin;
  try {
    if (new URL(cloudOrigin).origin === cloudOrigin) return cloudOrigin;
  } catch { /* The reference remains readable when the configured service is invalid. */ }
  return '';
}
export function local() {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin());
}
// These native operations also rotate the in-memory administrator identity. Keep them in AppAccess.
export const nativeAccountFlow = (op: Operation) => !web && [
  'createAdminSession', 'deleteAdminSession', 'changeAdminPassword', 'createSession', 'deleteSession',
].includes(op.id);

export type Result = { status: number; elapsed: number; headers: string; text: string; note?: string; request?: string };
export type Identity = { username: string; scope: string };
const adminPrefix = '/api/v1/admin/';
function checkService(signal: AbortSignal) {
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin()) && !local()) throw Error('请使用 HTTPS 或本机开发站点进行调试');
  if (signal.aborted) throw Error('请求已取消');
}
function send(path: string, method: string, req: Pick<Prepared, 'headers' | 'body'>, signal: AbortSignal, admin?: Admin) {
  checkService(signal);
  if (path.startsWith(adminPrefix)) {
    return sendAdmin(path.slice(adminPrefix.length), { headers: req.headers, body: req.body, method, signal, accessToken: admin?.accessToken });
  }
  return fetch(origin() + path, {
    method, signal, body: req.body, credentials: web ? 'same-origin' : 'include',
    cache: 'no-store', redirect: 'error',
    headers: { ...req.headers, 'X-XQ-Client': 'web', ...(!web && { Origin: origin() }) },
  });
}

async function session(admin: Admin | undefined, management: boolean, signal: AbortSignal) {
  const res = await send(management ? '/api/v1/admin/session' : '/api/v1/capabilities', 'GET',
    { headers: { Accept: 'application/json' } }, signal, management ? admin : undefined);
  if (res.status !== 200 || !res.headers.get('content-type')?.includes('application/json')) throw Error('暂时无法确认登录状态，请检查后台服务');
  const data = await res.json();
  const name = management ? data?.username : data?.account?.username;
  return data?.authenticated && typeof name === 'string' && typeof data.scope === 'string' && data.scope
    ? { username: name as string, scope: data.scope as string } : undefined;
}

// Capture the acting account before confirmation. The server checks the same scope on execution.
export async function identityFor(op: Operation, signal: AbortSignal, admin?: Admin): Promise<Identity | undefined> {
  if (op.access === 'public') return;
  const identity = await session(admin, op.admin, signal);
  if (!web && op.admin && identity) {
    const account = await session(undefined, false, signal);
    if (!admin || admin.mustChangePassword || identity.scope !== admin.scope || account?.username !== admin.username || identity.username !== account.username) {
      throw Error('请先在管理页面重新验证当前账号');
    }
  }
  return identity;
}

async function handshake(signal: AbortSignal, started: number): Promise<Result> {
  checkService(signal);
  const elapsed = () => Date.now() - started;
  let target;
  try { target = await new RoomsService().socket(signal); }
  catch (e) {
    if (e instanceof RoomsError && e.status) return { status: e.status, elapsed: elapsed(), headers: '',
      note: '申请连接票据失败，未发起握手。', text: displayJson({ code: e.code }) };
    throw Error('无法申请房间票据，请检查登录状态和网络');
  }
  if (signal.aborted) throw Error('请求已取消');
  return new Promise<Result>((resolve, reject) => {
    const socket = new WebSocket(target.url, target.protocols);
    function finish(open: boolean) {
      signal.removeEventListener('abort', cancel);
      socket.onopen = socket.onerror = socket.onclose = null;
      socket.close();
      if (!open) return reject(Error('握手未成功，请检查房间服务、会话和网络。'));
      resolve({ status: 101, elapsed: elapsed(), headers: 'Sec-WebSocket-Protocol: xq-rooms-v1',
        text: '握手成功，已主动断开。未加入房间或发送对局消息。' });
    }
    const cancel = () => finish(false);
    signal.addEventListener('abort', cancel, { once: true });
    socket.onopen = () => finish(socket.protocol === 'xq-rooms-v1');
    socket.onclose = socket.onerror = cancel;
  });
}

export async function execute(op: Operation, req: Prepared, signal: AbortSignal, identity?: Identity, admin?: Admin): Promise<Result> {
  if (nativeAccountFlow(op)) throw Error('请在 App 的账号页面完成该操作');
  const started = Date.now();
  if (op.method === 'WS') return handshake(signal, started);
  // The logout endpoint deletes the active cookie even when the game is signed out.
  if (op.id === 'deleteSession' && (!identity || (await session(undefined, false, signal))?.scope !== identity.scope)) {
    throw Error('请重新确认当前游戏账号，登录状态已改变。');
  }
  const headers = { ...req.headers };
  if (identity) headers[op.admin ? 'X-XQ-Admin-Scope' : 'X-XQ-Scope'] = identity.scope;
  const response = await send(req.path, op.method, { headers, body: req.body }, signal, admin);
  const status = response.status;
  const shown = ['Content-Type', 'X-Request-Id', 'ETag', 'Location', 'Retry-After', 'Cache-Control']
    .flatMap(key => response.headers.get(key) ? [`${key}: ${response.headers.get(key)}`] : []).join('\n');
  let text = '';
  if (status !== 204 && status !== 304) {
    const json = response.headers.get('content-type')?.includes('application/json');
    if (!json) {
      text = '服务没有返回 JSON，请检查当前站点的 API 代理。';
    } else {
      const data = await response.json().catch(() => undefined);
      text = data === undefined ? '响应不是有效的 JSON。' : displayJson(data);
    }
  }
  const request = describeRequest(op.method, origin() + req.path, {
    ...headers, 'X-XQ-Client': !web && op.admin ? 'native-admin' : 'web',
    ...((!web || write(op)) && { Origin: origin() }),
    ...(!web && admin?.accessToken && { Authorization: '[已隐藏]' }),
  }, req.body);
  return { status, elapsed: Date.now() - started, headers: shown, text, request };
}
