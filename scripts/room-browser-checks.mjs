import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';

// Test accounts may only be submitted to a preview on this machine. LAN mode is explicit.
export function checkRoomPreview(url) {
  const { hostname } = new URL(url);
  if (hostname === '127.0.0.1') return;
  assert.equal(process.env.ROOMS_METRO, '1');
  assert.equal(hostname, process.env.ROOMS_METRO_LAN);
  assert.match(hostname, /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/);
  assert.ok(Object.values(networkInterfaces()).flat().some(entry => entry.address === hostname));
}

export function checkRoomSockets(page, base, problems) {
  const web = new URL(base);
  const endpoint = web.origin.replace(/^http/, 'ws') + '/api/v1/rooms/play';
  page.on('websocket', socket => {
    const addr = new URL(socket.url());
    if (process.env.ROOMS_METRO === '1' && addr.host === web.host && ['/hot', '/message', '/events'].includes(addr.pathname)) return;
    if (addr.href !== endpoint) problems.push('Room socket must use the exact same-origin play endpoint');
    socket.on('socketerror', () => problems.push('Room WebSocket failed'));
  });
}
