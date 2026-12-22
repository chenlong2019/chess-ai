const { getDefaultConfig } = require('expo/metro-config');
const { prepareEndgames } = require('./scripts/prepare-endgames.cjs');
const { installRoomProxy, sameOrigin } = require('./scripts/metro-room-proxy.cjs');
const http = require('node:http');

// Both Expo dev and export serve public/. Only the small catalog goes into JS.
prepareEndgames();
const config = getDefaultConfig(__dirname);

const devProxy = [
  { prefix: '/api/v1', target: process.env.XQ_DEV_API_URL || 'http://127.0.0.1:8791', keepPrefix: true, api: true },
  { prefix: '/chess-cpp', target: process.env.XQ_DEV_CPP_URL || 'http://127.0.0.1:8787', keepPrefix: false },
  { prefix: '/jieqi-cpp', target: process.env.XQ_DEV_JIEQI_CPP_URL || 'http://127.0.0.1:8789', keepPrefix: false },
  { prefix: '/pikafish', target: process.env.XQ_DEV_PIKAFISH_URL || 'http://127.0.0.1:8788', keepPrefix: false },
  { prefix: '/records-service', target: process.env.XQ_DEV_RECORDS_URL || 'http://127.0.0.1:8791', keepPrefix: false },
];
const appOrigin = process.env.APP_ORIGIN || 'http://127.0.0.1:8081';

function createDevProxy() {
  return (req, res, next) => {
    const pathname = (req.url || '').split('?')[0];
    const rule = devProxy.find(({ prefix }) => pathname === prefix || pathname.startsWith(prefix + '/'));
    if (!rule) return next();

    const target = new URL(rule.target);
    const headers = { ...req.headers, host: target.host };
    delete headers['x-xq-background'];
    delete headers['x-xq-build'];
    delete headers['x-real-ip'];
    if (!rule.api) delete headers.cookie;
    if (rule.prefix === '/jieqi-cpp') {
      if (headers.origin && !sameOrigin(req)) {
        res.writeHead(403);
        return res.end();
      }
      delete headers.authorization;
      delete headers.origin;
    } else if (rule.api) {
      installRoomProxy(req.socket.server, target, appOrigin);
      if (sameOrigin(req)) headers.origin = appOrigin;
    } else if (rule.prefix === '/pikafish' && sameOrigin(req)) {
      // Pikafish compares Origin with Host, which the proxy has changed to the loopback service.
      headers.origin = target.origin;
    }

    const upstream = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      method: req.method,
      path: rule.keepPrefix ? req.url : (req.url || '').slice(rule.prefix.length) || '/',
      headers,
    }, (reply) => {
      res.writeHead(reply.statusCode || 502, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ code: 'DEV_PROXY_UNAVAILABLE', message: `开发代理无法连接 ${rule.target}` }));
    });
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
    req.pipe(upstream);
  };
}

const defaultEnhanceMiddleware = config.server && config.server.enhanceMiddleware;
config.server = {
  ...config.server,
  enhanceMiddleware(metroMiddleware, server) {
    const next = typeof defaultEnhanceMiddleware === 'function'
      ? defaultEnhanceMiddleware(metroMiddleware, server)
      : metroMiddleware;
    const proxy = createDevProxy();
    return (req, res, done) => proxy(req, res, () => next(req, res, done));
  },
};

module.exports = config;
