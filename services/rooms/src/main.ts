import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, randomInt } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { Room, type Guest, type Peer, type Stats } from './room.ts';
import { Store, StorageError } from './store.ts';
import {
  check, idleMs, Limit, nickname, nowMs, parse, protocolVersion, RequestError, rulesVersion,
  settings, type Fields,
} from './protocol.ts';

const text = { 'content-type': 'application/json; charset=utf-8' };
// 局域网服务用 Bearer token、不依赖 cookie，因此放开任意来源：
// Web 端常见的是页面在 :8081、房间服务在 :8083，不放行浏览器会直接拦掉。
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-max-age': '600',
};
const sessionMs = idleMs;
const codePattern = /^\d{6}$/;

export interface ServiceOptions {
  port?: number;
  host?: string;
  db?: string;
  publicHost?: string;
  tls?: { cert: string; key: string };
  tickMs?: number;
}
export interface Service {
  readonly server: HttpServer;
  readonly wss: WebSocketServer;
  readonly store: Store;
  readonly rooms: Map<string, Room>;
  readonly stats: Stats;
  readonly port: number;
  readonly origin: string;
  close: () => Promise<void>;
}

interface Session { guest: Guest; expires: number }
interface Socket { room?: Room; peer: Peer; alive: boolean }

function body(req: IncomingMessage): Promise<Fields> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64 * 1024) { reject(new RequestError('BODY_TOO_LARGE', 413)); req.destroy(); return; }
      parts.push(chunk);
    });
    req.on('end', () => resolve(parse(Buffer.concat(parts).toString('utf8'))));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, data: Fields) {
  res.writeHead(status, { ...text, ...cors, 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

export async function createService(options: ServiceOptions = {}): Promise<Service> {
  const db = options.db ?? fileURLToPath(new URL('../data/rooms.sqlite', import.meta.url));
  const store = new Store(db);
  const stats: Stats = { reconnects: 0, mismatches: 0, interruptions: {}, storageErrors: 0 };
  const rooms = new Map<string, Room>();
  const byCode = new Map<string, string>();
  const sessions = new Map<string, Session>();
  const creations = new Map<string, string>();
  const limits = new Map<string, Limit>();
  const sockets = new Map<WebSocket, Socket>();

  const limit = (key: string, at: number, count: number, period: number) => {
    let entry = limits.get(key);
    if (!entry) { entry = new Limit(); limits.set(key, entry); }
    entry.take(at, count, period);
  };
  const remote = (req: IncomingMessage) => req.socket.remoteAddress ?? 'unknown';
  const session = (req: IncomingMessage, url: URL) => {
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
    const token = bearer ?? url.searchParams.get('token');
    const found = token ? sessions.get(token) : undefined;
    check(found && found.expires > Date.now(), 'UNAUTHORIZED', 401);
    found!.expires = Date.now() + sessionMs;
    return found!.guest;
  };

  const server = options.tls
    ? createHttpsServer({ cert: readFileSync(options.tls.cert), key: readFileSync(options.tls.key) })
    : createHttpServer();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const reply = (ws: WebSocket, data: Fields) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
  };

  const onError = (ws: WebSocket, error: unknown, requestId?: unknown) => {
    if (error instanceof StorageError) stats.storageErrors++;
    const code = error instanceof Error ? error.message : 'INTERNAL_ERROR';
    const status = error instanceof RequestError ? error.status : 500;
    reply(ws, { type: 'ERROR', code, status, requestId });
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const at = Date.now();
    const path = url.pathname;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'cache-control': 'no-store' });
      return res.end();
    }
    if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true, protocolVersion, rulesVersion });
    if (req.method === 'GET' && path === '/stats') {
      return send(res, 200, { activeRooms: rooms.size, activeGames: [...rooms.values()].filter(r => r.active).length,
        ...stats, interruptedOnOpen: store.interruptedOnOpen, uptimeMs: nowMs() });
    }
    if (req.method === 'GET' && path.startsWith('/games/')) {
      try {
        const token = req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice(7) : url.searchParams.get('token');
        check(token, 'UNAUTHORIZED', 401);
        return send(res, 200, store.read(decodeURIComponent(path.slice(7)), token!, at));
      } catch (error) {
        return send(res, error instanceof RequestError ? error.status : 500,
          { error: error instanceof Error ? error.message : 'INTERNAL_ERROR' });
      }
    }
    if (req.method !== 'POST') return send(res, 404, { error: 'NOT_FOUND' });
    const input = await body(req);
    limit(`http:${remote(req)}`, at, 30, 60_000);
    if (path === '/guests') {
      const guest: Guest = { id: randomBytes(16).toString('base64url'), nickname: nickname(input.nickname) };
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, { guest, expires: at + sessionMs });
      return send(res, 200, { token, guestId: guest.id, nickname: guest.nickname, expiresAt: at + sessionMs,
        protocolVersion, rulesVersion });
    }
    const guest = session(req, url);
    if (path === '/rooms') {
      const key = `${guest.id}/${typeof input.requestId === 'string' ? input.requestId : ''}`;
      const existing = creations.get(key);
      if (existing && rooms.has(existing) && !rooms.get(existing)!.closed) {
        return send(res, 200, rooms.get(existing)!.creation());
      }
      const config = settings(input.settings);
      limit(`create:${guest.id}`, at, 5, 60_000);
      for (const [id, room] of rooms) {
        if (room.host === guest && !room.closed) {
          creations.set(key, id);
          return send(res, 200, room.creation());
        }
      }
      let code = '';
      for (let attempt = 0; attempt < 100; attempt++) {
        const candidate = String(randomInt(1_000_000)).padStart(6, '0');
        if (!byCode.has(candidate)) { code = candidate; break; }
      }
      check(code, 'NO_FREE_CODE', 503);
      const room = new Room(store, stats, code, guest, config, nowMs());
      rooms.set(room.roomId, room);
      byCode.set(code, room.roomId);
      creations.set(key, room.roomId);
      const host = options.publicHost ?? req.headers.host ?? 'localhost';
      const scheme = options.tls ? 'https' : 'http';
      const invite = new URL('/rooms/online', `${scheme}://${host}`);
      invite.searchParams.set('roomId', room.roomId);
      invite.searchParams.set('code', code);
      invite.searchParams.set('invite', room.invite);
      invite.searchParams.set('expiresAt', String(room.inviteExpiresAt));
      return send(res, 200, { ...room.creation(), inviteUrl: invite.toString() });
    }
    if (path === '/rooms/lookup') {
      limit(`lookup:${guest.id}`, at, 20, 60_000);
      if (input.mode !== undefined) check(input.mode === 'online', 'BAD_MODE');
      const code = typeof input.code === 'string' ? input.code.replace(/\s/g, '') : undefined;
      if (input.roomId !== undefined || input.invite !== undefined) {
        const room = rooms.get(String(input.roomId));
        check(room && !room.closed, 'ROOM_NOT_FOUND', 404);
        check(input.invite === room!.invite, 'BAD_INVITE');
        check(room!.inviteExpiresAt > Date.now(), 'INVITE_EXPIRED', 410);
        if (code) check(code === room!.code, 'BAD_CODE');
        return send(res, 200, room!.lookup());
      }
      check(code && codePattern.test(code), 'BAD_CODE');
      const roomId = byCode.get(code!);
      const room = roomId ? rooms.get(roomId) : undefined;
      check(room && !room.closed, 'ROOM_NOT_FOUND', 404);
      return send(res, 200, room!.lookup());
    }
    return send(res, 404, { error: 'NOT_FOUND' });
  }

  server.on('request', (req, res) => {
    handle(req, res).catch(error => {
      const status = error instanceof RequestError ? error.status : 500;
      if (!res.headersSent) send(res, status, { error: error instanceof Error ? error.message : 'INTERNAL_ERROR' });
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/play') { socket.destroy(); return; }
    let guest: Guest;
    try { guest = session(req, url); }
    catch { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => {
      const peer: Peer = { guest, send: data => reply(ws, data) };
      sockets.set(ws, { peer, alive: true });
      ws.on('pong', () => { const state = sockets.get(ws); if (state) state.alive = true; });
      ws.on('message', raw => {
        const state = sockets.get(ws);
        if (!state) return;
        let input: Fields;
        try { input = parse(raw.toString()); }
        catch (error) { return onError(ws, error); }
        try {
          if (!state.room) {
            check(input.type === 'JOIN' || input.type === 'RESUME', 'JOIN_REQUIRED');
            if (input.protocolVersion !== undefined) check(input.protocolVersion === protocolVersion, 'VERSION_MISMATCH');
            if (input.rulesVersion !== undefined) check(input.rulesVersion === rulesVersion, 'RULES_MISMATCH');
            const room = rooms.get(String(input.roomId));
            check(room && !room.closed, 'ROOM_NOT_FOUND', 404);
            room!.join(peer, input, nowMs());
            state.room = room!;
          } else {
            state.room.command(peer, input, nowMs());
          }
          const token = url.searchParams.get('token');
          const found = token ? sessions.get(token) : undefined;
          if (found) found.expires = Date.now() + sessionMs;
        } catch (error) { onError(ws, error, input.requestId); }
      });
      ws.on('close', () => {
        const state = sockets.get(ws);
        sockets.delete(ws);
        if (state?.room) {
          try { state.room.disconnect(peer, nowMs()); }
          catch (error) { if (error instanceof StorageError) stats.storageErrors++; }
        }
      });
      ws.on('error', () => {});
    });
  });

  const tick = setInterval(() => {
    const at = nowMs();
    for (const [id, room] of rooms) {
      try { room.tick(at); }
      catch (error) { if (error instanceof StorageError) stats.storageErrors++; }
      if (room.closed) { rooms.delete(id); byCode.delete(room.code); }
    }
    const wall = Date.now();
    for (const [token, value] of sessions) if (value.expires <= wall) sessions.delete(token);
    for (const [key, id] of creations) if (!rooms.has(id)) creations.delete(key);
  }, options.tickMs ?? 1000);
  const purge = setInterval(() => {
    try { store.purge(); } catch { /* a failing purge must not kill the tick loop */ }
  }, 60_000);
  const heartbeat = setInterval(() => {
    for (const [ws, state] of sockets) {
      if (!state.alive) { ws.terminate(); continue; }
      state.alive = false;
      ws.ping();
    }
  }, 2000);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 8083, options.host ?? '0.0.0.0', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : (options.port ?? 8083);
  const origin = `${options.tls ? 'https' : 'http'}://127.0.0.1:${port}`;

  return {
    server, wss, store, rooms, stats, port, origin,
    close: async () => {
      clearInterval(tick); clearInterval(purge); clearInterval(heartbeat);
      for (const [ws] of sockets) ws.terminate();
      await new Promise<void>(resolve => wss.close(() => resolve()));
      await new Promise<void>(resolve => server.close(() => resolve()));
      store.close();
    },
  };
}

// Direct execution: node src/main.ts
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.ROOMS_PORT ?? 8083);
  const tls = process.env.ROOMS_TLS_CERT && process.env.ROOMS_TLS_KEY
    ? { cert: process.env.ROOMS_TLS_CERT, key: process.env.ROOMS_TLS_KEY } : undefined;
  const service = await createService({ port, host: process.env.ROOMS_HOST, db: process.env.ROOMS_DB,
    publicHost: process.env.ROOMS_PUBLIC_HOST, tls });
  console.log(`[rooms] listening on ${port} (${tls ? 'https/wss' : 'http/ws'}), ${service.store.interruptedOnOpen} game(s) interrupted on restart`);
  const stop = () => { void service.close().then(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
