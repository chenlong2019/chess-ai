import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { MAX_DEPTH, positionForAI } from '../modules/jieqi-engine/ai/engine.ts';
import { nativeInput } from '../modules/jieqi-engine/ai/native.ts';
import { createGame, legalTargets } from '../modules/jieqi-engine/rules.ts';
import { createJieqiServer } from './serve-jieqi-cpp.mjs';

const position = positionForAI(createGame());
const opening = nativeInput(position);
const origin = 'http://127.0.0.1:8081';
const request = (base, body = opening, headers = { origin }) => fetch(`${base}/analyze`, { method: 'POST', body, headers });

async function listen(t, server = createJieqiServer()) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('本机服务用同一份 C++ 搜索返回实走、深度、节点、候选和概率', async t => {
  const base = await listen(t);
  const response = await request(base);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const report = await response.json();
  assert.equal(report.version, 2);
  assert.ok(report.depth >= 3 && report.depth <= MAX_DEPTH);
  assert.equal(report.fullDepth, 2);
  assert.equal(report.complete, false);
  assert.ok(report.nodes > 66721);
  assert.ok(report.elapsedMs <= 1050);
  assert.equal(report.candidates.filter(c => c.depth === report.depth).length, 6);
  assert.equal(report.candidates.length, 44);
  const v1 = await (await request(base, nativeInput(position, { maxDepth: 2 }))).json();
  assert.equal(v1.complete, true);
  assert.equal(v1.depth, 2);
  assert.equal(v1.nodes, 66721);
  assert.deepEqual(v1.best, { from: 64, to: 28 });
  const best = report.candidates.find(c => c.from === report.best.from && c.to === report.best.to);
  assert.equal(best.depth, report.depth);
  assert.equal(best.score, report.score);
  assert.equal(best.branches.length, 6);
  for (const c of report.candidates) {
    assert.ok(legalTargets(position, c.from).includes(c.to));
    const mean = c.branches.reduce((sum, b) => sum + b.probability * b.score, 0);
    assert.ok(Math.abs(c.score - mean) < 1e-7);
  }
  const shallow = await (await request(base, nativeInput(position, { maxDepth: 1 }))).json();
  assert.equal(shallow.depth, 1);
  assert.equal(shallow.nodes, 259);
  const expired = await (await request(base, nativeInput(position, { timeMs: 0 }))).json();
  assert.equal(expired.depth, 0);
  assert.deepEqual(expired.candidates, []);
  assert.ok(legalTargets(position, expired.best.from).includes(expired.best.to));
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { engine: 'jieqi-cpp', active: 0 });
});

test('本机服务拒绝非本地来源、整盘存档和超出测试范围的请求', async t => {
  const base = await listen(t);
  const forbidden = await request(base, opening, { origin: 'https://example.org' });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers.get('access-control-allow-origin'), null);
  assert.equal((await request(base, JSON.stringify(createGame()))).status, 400);
  assert.equal((await request(base, opening, { 'content-type': 'application/json' })).status, 415);
  assert.equal((await request(base, ' '.repeat(16385))).status, 413);
  for (const invalid of [opening + opening, opening.slice(0, 60), opening.replace('1000', '1001'),
    ...[0, 17, -1, '3.1'].map(n => opening.replace(`1000 ${MAX_DEPTH} `, `1000 ${n} `))]) {
    assert.equal((await request(base, invalid)).status, 400);
  }
  assert.equal((await fetch(`${base}/analyze`)).status, 405);
  assert.equal((await fetch(`${base}/missing`)).status, 404);
});

test('Metro 将同源请求转发至揭棋服务，不携带登录凭据，不影响普通网页路由', async t => {
  const engine = createJieqiServer();
  const received = [];
  engine.on('request', req => received.push(req.headers));
  t.mock.property(process, 'env', { ...process.env, XQ_DEV_JIEQI_CPP_URL: await listen(t, engine) });
  const { default: config } = await import('../metro.config.js');
  const middleware = config.server.enhanceMiddleware((req, res) => res.end('web'), {});
  const web = await listen(t, createServer(middleware));
  const base = web + '/jieqi-cpp';
  assert.equal((await request(base, opening, { origin: 'https://example.org' })).status, 403);
  const response = await request(base, opening, { origin: web, cookie: 'test=cookie', authorization: 'test' });
  assert.equal(response.status, 200);
  assert.ok((await response.json()).depth >= 3);
  assert.equal(received.length, 1);
  assert.equal(received[0].cookie, undefined);
  assert.equal(received[0].authorization, undefined);
  assert.equal(received[0].origin, undefined);
  assert.equal(await (await fetch(web + '/jieqi/ai')).text(), 'web');
});
