const http = require('node:http');

const playPath = '/api/v1/rooms/play';

function sameOrigin(req) {
  const { host, origin } = req.headers;
  const scheme = req.socket.encrypted ? 'https' : 'http';
  return !!host && origin === `${scheme}://${host.toLowerCase()}`;
}

function reject(socket, status) {
  socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function forwardUpgrade(req, socket, head, target, appOrigin) {
  socket.on('error', () => socket.destroy());
  if (!sameOrigin(req)) return reject(socket, 403);
  if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') return reject(socket, 400);

  // Only the one-time ticket in the subprotocol is needed. Never forward cookies or bearer tokens.
  const headers = { connection: 'Upgrade', upgrade: 'websocket', origin: appOrigin };
  for (const key of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) {
    if (req.headers[key]) headers[key] = req.headers[key];
  }
  const upstream = http.request({
    hostname: target.hostname, port: target.port || 80, path: playPath, headers, agent: false,
  });
  socket.once('close', () => upstream.destroy());
  upstream.setTimeout(5000, () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
  upstream.on('response', reply => {
    reply.resume();
    reject(socket, reply.statusCode || 502);
  });
  upstream.on('upgrade', (reply, peer, extra) => {
    peer.on('error', () => peer.destroy());
    if (socket.destroyed) return peer.destroy();
    peer.setTimeout(0);
    socket.once('close', () => peer.destroy());
    peer.once('close', () => socket.destroy());
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(reply.headers)
      .map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`);
    if (extra.length) socket.write(extra);
    if (head.length) peer.write(head);
    socket.pipe(peer).pipe(socket);
  });
  upstream.end();
}

// Expo 58 closes unknown upgrades. Route the room endpoint first and keep Metro's own dispatcher
// for HMR and debugging. The HTTP server is available on the ticket request before any room socket.
const installed = new WeakSet();
function installRoomProxy(server, target, appOrigin) {
  if (!server || installed.has(server)) return;
  const listeners = server.rawListeners('upgrade');
  for (const listener of listeners) server.off('upgrade', listener);
  server.on('upgrade', (req, socket, head) => {
    if (req.url === playPath) return forwardUpgrade(req, socket, head, target, appOrigin);
    if (!listeners.length) return socket.destroy();
    for (const listener of listeners) listener.call(server, req, socket, head);
  });
  installed.add(server);
}

module.exports = { installRoomProxy, sameOrigin };
