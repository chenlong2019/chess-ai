import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { installRoomProxy } from './metro-room-proxy.cjs';

const play = '/api/v1/rooms/play';
const localOrigin = 'http://127.0.0.1:8081';
const webHost = '192.168.0.10:8082';
const protocols = 'xq-rooms-v1, test-only';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return new URL(`http://127.0.0.1:${server.address().port}`);
}

function upgrade(base, path, origin = `http://${webHost}`) {
  const headers = {
    host: webHost, connection: 'Upgrade', upgrade: 'websocket',
    'sec-websocket-protocol': protocols, 'sec-websocket-version': '13',
    cookie: 'test=only', authorization: 'Bearer test-only',
  };
  if (origin) headers.origin = origin;
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, base), { headers, agent: false });
    req.on('response', res => { res.resume(); resolve({ status: res.statusCode }); });
    req.on('upgrade', (res, socket, head) => resolve({ status: res.statusCode, socket, head }));
    req.on('error', reject);
    req.end();
  });
}

test('LAN room upgrades retain tickets, filter credentials and preserve Metro routing', { timeout: 5000 }, async t => {
  const seen = [];
  const backend = createServer();
  const target = await listen(t, backend);
  backend.on('upgrade', (req, socket) => {
    seen.push(req);
    if (seen.length === 1) return socket.end('HTTP/1.1 401 Rejected\r\nConnection: close\r\n\r\n');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello');
    socket.on('data', bytes => socket.write(bytes));
    socket.on('end', () => socket.end());
  });
  const metro = createServer();
  const base = await listen(t, metro);
  const handled = [];
  metro.on('upgrade', (req, socket) => {
    handled.push(req.url);
    socket.end('HTTP/1.1 404 Metro\r\nConnection: close\r\n\r\n');
  });
  installRoomProxy(metro, target, localOrigin);
  installRoomProxy(metro, target, localOrigin);
  for (const path of ['/hot?platform=web', '/message', play + '?query=ignored', '/other']) {
    assert.equal((await upgrade(base, path)).status, 404);
  }
  assert.deepEqual(handled, ['/hot?platform=web', '/message', play + '?query=ignored', '/other']);
  for (const origin of [null, 'http://other.invalid', 'http://192.168.0.10:8081', 'https://' + webHost]) {
    assert.equal((await upgrade(base, play, origin)).status, 403);
  }
  assert.equal(seen.length, 0);
  assert.equal((await upgrade(base, play)).status, 401);
  const { status, head, socket } = await upgrade(base, play);
  t.after(() => socket.destroy());
  assert.equal(status, 101);
  assert.equal(seen.length, 2);
  const { headers, url } = seen[1];
  assert.equal(url, play);
  assert.equal(headers.origin, localOrigin);
  assert.equal(headers.host, target.host);
  assert.equal(headers['sec-websocket-protocol'], protocols);
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
  let received = head.toString();
  socket.write(' move');
  for await (const bytes of socket) {
    received += bytes.toString();
    if (received.length >= 10) break;
  }
  assert.equal(received, 'hello move');
});
