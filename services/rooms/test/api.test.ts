import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createService, type Service } from '../src/main.ts';
import type { Fields } from '../src/protocol.ts';

const HASH0 = 'a'.repeat(16);
const HASH1 = 'b'.repeat(16);

interface Client {
  ws: WebSocket;
  messages: Fields[];
  send: (input: Fields) => void;
  command: (input: Fields) => Promise<Fields>;
  wait: (type: string, timeout?: number) => Promise<Fields>;
}

async function api(service: Service, path: string, body: Fields, token?: string) {
  const res = await fetch(`${service.origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() as Fields };
}

function connect(service: Service, token: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${service.port}/play?token=${token}`);
    const messages: Fields[] = [];
    const pending: { match: (m: Fields) => boolean; resolve: (value: Fields) => void;
      reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
    const dispatch = (message: Fields) => {
      messages.push(message);
      for (let i = pending.length - 1; i >= 0; i--) {
        if (pending[i].match(message)) {
          clearTimeout(pending[i].timer);
          pending.splice(i, 1)[0].resolve(message);
        }
      }
    };
    const waitFor = (match: (m: Fields) => boolean, label: string, timeout = 8000) => {
      const found = messages.find(match);
      if (found) return Promise.resolve(found);
      return new Promise<Fields>((ok, fail) => {
        pending.push({ match, resolve: ok, reject: fail,
          timer: setTimeout(() => fail(new Error(`timeout waiting for ${label}`)), timeout) });
      });
    };
    ws.on('message', raw => dispatch(JSON.parse(raw.toString()) as Fields));
    ws.once('error', reject);
    ws.once('open', () => resolve({
      ws, messages,
      send: input => ws.send(JSON.stringify(input)),
      wait: (type, timeout) => waitFor(m => m.type === type, type, timeout),
      command: async input => {
        const reply = waitFor(m => m.requestId === input.requestId, `reply ${String(input.requestId)}`);
        ws.send(JSON.stringify(input));
        return reply;
      },
    }));
  });
}

test('HTTP + WSS: guest, create, lookup, join, start, commit and read-only record', async t => {
  const service = await createService({ port: 0, db: ':memory:', tickMs: 100 });
  t.after(() => service.close());
  const hostGuest = await api(service, '/guests', { nickname: '杨柳' });
  const guestGuest = await api(service, '/guests', { nickname: '小周' });
  assert.equal(hostGuest.status, 200);
  const hostToken = hostGuest.data.token as string;
  const guestToken = guestGuest.data.token as string;

  const health = await fetch(`${service.origin}/health`);
  assert.equal((await health.json() as Fields).protocolVersion, 1);
  assert.equal((await api(service, '/rooms', {}, '')).status, 401);

  assert.equal((await fetch(`${service.origin}/rooms`)).status, 401);
  const created = await api(service, '/rooms', { requestId: 'c1', settings: { hostColor: 'red', listed: true } }, hostToken);
  assert.equal(created.status, 200);
  const { roomId, code, invitation, inviteUrl, resumeToken } = created.data;
  assert.match(code as string, /^\d{6}$/);
  assert.match(inviteUrl as string, /\/rooms\/online\?/);
  const invite = invitation as Fields;

  // Re-sending the same creation request returns the original room.
  assert.equal((await api(service, '/rooms', { requestId: 'c1' }, hostToken)).data.roomId, roomId);

  const lookup = await api(service, '/rooms/lookup', { code }, guestToken);
  assert.equal(lookup.status, 200);
  assert.equal(lookup.data.roomId, roomId);
  assert.equal(lookup.data.host, '杨柳');
  assert.equal(lookup.data.playerSlots, 1);
  const byInvite = await api(service, '/rooms/lookup', { roomId, invite: invite.inviteToken }, guestToken);
  assert.equal(byInvite.status, 200);
  assert.equal((await api(service, '/rooms/lookup', { roomId, invite: 'wrong' }, guestToken)).status, 400);
  assert.equal((await api(service, '/rooms/lookup', { code: '000000' }, guestToken)).status, 404);
  assert.equal((await api(service, '/rooms/lookup', { code, mode: 'lan' }, guestToken)).status, 400);

  const host = await connect(service, hostToken);
  const guest = await connect(service, guestToken);
  t.after(() => { host.ws.close(); guest.ws.close(); });
  host.send({ type: 'JOIN', roomId, role: 'player', protocolVersion: 1, rulesVersion: 1 });
  guest.send({ type: 'JOIN', roomId, role: 'player', protocolVersion: 1, rulesVersion: 1 });
  assert.equal((await host.wait('JOINED')).role, 'player');
  const list = await fetch(`${service.origin}/rooms?role=player&offset=0`, { headers: { authorization: `Bearer ${guestToken}` } });
  assert.deepEqual((await list.json() as Fields).items, [lookup.data]);
  const application = await host.wait('APPLICATION');
  assert.equal((await guest.wait('PENDING')).applicationId, application.applicationId);

  const badVersion = await connect(service, guestToken);
  badVersion.send({ type: 'JOIN', roomId, role: 'player', protocolVersion: 99 });
  assert.equal((await badVersion.wait('ERROR')).code, 'VERSION_MISMATCH');
  badVersion.ws.close();

  assert.equal((await host.command({ type: 'APPROVE', applicationId: application.applicationId, requestId: 'a1' })).type, 'ACK');
  assert.equal((await guest.wait('JOINED')).role, 'player');

  assert.equal((await host.command({ type: 'READY', ready: true, revision: 1, requestId: 'r1' })).type, 'ACK');
  assert.equal((await guest.command({ type: 'READY', ready: true, revision: 1, requestId: 'r2' })).type, 'ACK');
  assert.equal((await host.command({ type: 'START', revision: 1, requestId: 's1' })).type, 'ACK');
  const start = await host.wait('START');
  const gameId = start.gameId as string;
  assert.equal(String(start.initialBoard).slice(0, 3), '89a');
  assert.equal((await host.command({ type: 'START_OK', gameId, hash: HASH0, requestId: 'o1' })).type, 'ACK');
  assert.equal((await guest.command({ type: 'START_OK', gameId, hash: HASH0, requestId: 'o2' })).type, 'ACK');
  assert.equal((await host.wait('COUNTDOWN')).gameId, gameId);
  const begin = await host.wait('BEGIN');
  assert.equal(begin.gameId, gameId);
  assert.ok(begin.readToken);

  const commit = await host.command({ type: 'MOVE', gameId, step: 1, from: [7, 7], to: [4, 7],
    prevHash: HASH0, hash: HASH1, requestId: 'm1' });
  assert.equal(commit.type, 'COMMIT');
  assert.equal(commit.step, 1);
  assert.equal((await guest.wait('COMMIT')).hash, HASH1);

  // GET /games/:id is read-only and needs the independent token, not the session token.
  assert.equal((await fetch(`${service.origin}/games/${gameId}?token=${hostToken}`)).status, 404);
  const recordRes = await fetch(`${service.origin}/games/${gameId}?token=${begin.readToken}`);
  assert.equal(recordRes.status, 200);
  const record = await recordRes.json() as Fields;
  assert.equal(record.step, 1);
  assert.equal(record.mode, 'online');
  assert.deepEqual((record.record as Fields).moves, [['red', 7, 7, 4, 7]]);

  guest.ws.close();
  assert.equal((await host.wait('PAUSE')).reason, 'disconnect');
  const chat = await host.command({ type: 'CHAT', text: '等待重连', requestId: 'c1' });
  assert.equal(chat.code, 'CHAT_PAUSED');

  const stats = await (await fetch(`${service.origin}/stats`)).json() as Fields;
  assert.equal(stats.activeRooms, 1);
  assert.equal(resumeToken !== undefined, true);
});
