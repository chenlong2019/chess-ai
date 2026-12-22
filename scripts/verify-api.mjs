import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import spec from '../src/documents/generated/openapi.json' with { type: 'json' };
import { schemaCheck } from './documents/validate-api.mjs';

const out = fileURLToPath(new URL('../output/playwright/api/', import.meta.url));
const all = Object.values(spec.paths).flatMap(path => Object.values(path));
const integration = process.argv.includes('--integration');
const full = process.argv.includes('--all');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const shot = (page, name) => page.screenshot({ path: `${out}/${name}.png`, animations: 'disabled' });

async function layout(page) {
  const bad = await page.evaluate(() => {
    const nodes = document.querySelectorAll('[data-testid^="api-"]');
    return [document.documentElement, ...nodes].filter(n => n.scrollWidth > n.clientWidth + 1)
      .map(n => [n.dataset.testid ?? 'root', n.scrollWidth, n.clientWidth]);
  });
  assert.deepEqual(bad, [], `Overflow at ${page.url()}: ${bad}`);
}

test('API explorer • public reference, export, responsive screens and real requests', { timeout: 420000 }, async t => {
  await mkdir(out, { recursive: true });
  let base = process.argv.find(v => v.startsWith('http://')) ?? 'http://127.0.0.1:8081';
  let state;
  if (integration) {
    process.chdir(fileURLToPath(new URL('../../chess-admin/', import.meta.url)));
    process.env.LOG_LEVEL = 'error';
    const { preview } = await import('../../chess-admin/test/preview.mjs');
    const { adminCli } = await import('../../chess-admin/test/admin-helpers.mjs');
    state = await preview(t);
    base = state.origin;
    await adminCli('grant-admin', 'alice');
  }
  assert.equal(new URL(base).origin, base);
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1320, height: 895 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [], requests = [];
  const id = name => page.getByTestId(name);
  const click = name => button(page, name).click();
  const select = name => tab(page, name).click();
  const visit = path => page.goto(base + path, { waitUntil: 'domcontentloaded' });
  const detail = async name => {
    await visit(`/docs/api?operation=${name}`);
    await id('api-detail').getByText(name, { exact: true }).waitFor();
  };
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource.*status of (401|403|404|409|422|429|503)/i.test(m.text())) errors.push(m.text()); });
  page.on('request', req => {
    const u = new URL(req.url());
    if (u.pathname.startsWith('/api/')) {
      if (u.origin !== base || !u.pathname.startsWith('/api/v1/')) errors.push('Unexpected API destination');
      requests.push([req.method(), u.pathname]);
    }
  });
  try {
    await visit('/docs');
    await page.getByRole('link', { name: '接口文档与在线调试' }).click();
    await id('api-index').waitFor();
    await id('request-sample').waitFor();
    await shot(page, 'explorer');
    await select('返回结构');
    await click('已登录');
    assert.equal(JSON.parse(await id('response-sample').textContent()).account.isAdmin, false);
    await click('服务受限');
    assert.equal(JSON.parse(await id('response-sample').textContent()).enabled, false);
    const done = page.waitForEvent('download');
    await click('导出 OpenAPI');
    const file = await done;
    assert.deepEqual(JSON.parse(await readFile(await file.path(), 'utf8')), spec);
    await id('api-search').fill('不存在的接口---');
    await page.getByText('没有匹配的接口').waitFor();
    await click('查看全部接口');
    await id('api-search').fill('POST versionConstraint');
    await id('op-submitTask').waitFor();
    await id('api-search').fill('POST /api/v1/tasks');
    await id('op-submitTask').click();
    await id('api-detail').getByText('submitTask', { exact: true }).waitFor();
    await layout(page);
    await shot(page, 'submit');
    await click('cURL');
    await click('复制请求示例');
    await page.getByText('已复制').waitFor();
    const sample = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(sample.startsWith(`curl -X POST '${base}/api/v1/tasks'`) && sample.includes('statistics'));
    await select('返回结构');
    await button(page, '字段 result').click();
    await page.getByText('分支 1', { exact: true }).waitFor();
    await select('错误码');
    await page.getByText('UNSUPPORTED_CAPABILITY', { exact: true }).waitFor();
    await shot(page, 'errors');
    await select('在线调试');
    await id('input-body').fill('{');
    await click('发送请求');
    await page.getByRole('alert').filter({ hasText: 'JSON' }).waitFor();
    await click('重置');
    assert.equal(JSON.parse(await id('input-body').inputValue()).taskType, 'statistics');
    await visit('/docs/api-scheduler?section=6');
    await page.getByRole('link', { name: '接口文档与在线调试' }).click();
    await page.waitForURL('**/docs/api?operation=getAttempts');
    await select('在线调试');
    await click('发送请求');
    await page.getByRole('alert').filter({ hasText: /taskId/ }).waitFor();
    await visit('/docs/api?operation=unknown');
    await page.getByText('未找到该接口，请从目录中选择。').waitFor();
    await page.setViewportSize({ width: 375, height: 780 });
    await visit('/docs/api');
    await id('api-index').waitFor();
    await shot(page, 'mobile-index');
    await id('api-search').fill('ADMIN_CONFLICT');
    await id('op-stopAdminJob').click();
    await select('在线调试');
    await layout(page);
    await shot(page, 'mobile-form');
    const key = await id('input-Idempotency-Key').inputValue();
    const task = randomUUID();
    await id('input-id').fill(task);
    await select('请求参数');
    await select('在线调试');
    assert.equal(await id('input-id').inputValue(), task);
    assert.equal(await id('input-Idempotency-Key').inputValue(), key);
    await click('生成新键');
    assert.notEqual(await id('input-Idempotency-Key').inputValue(), key);
    await click('返回接口目录');
    await id('api-index').waitFor();
    assert.equal(await id('api-search').inputValue(), 'ADMIN_CONFLICT');
    assert.equal(new URL(page.url()).searchParams.has('operation'), false);
    await detail('resetUserPassword');
    await select('在线调试');
    await id('input-newPassword').fill(randomUUID());
    await select('错误码');
    await select('在线调试');
    assert.equal(await id('input-newPassword').inputValue(), '');
    await detail('readRoomGame');
    await select('返回结构');
    await click('字段 record');
    await click('字段 分支 1');
    await click('字段 moves');
    await page.getByText('终点行', { exact: false }).first().waitFor();
    await layout(page);
    await click('字段 分支 1');
    await click('字段 分支 2');
    await click('字段 moves');
    await click('字段 reveals');
    await page.getByText('captured', { exact: true }).waitFor();
    await layout(page);
    await page.setViewportSize({ width: 1024, height: 640 });
    await detail('stopAdminJob');
    await page.waitForFunction(() => {
      const row = document.querySelector('[data-testid="op-stopAdminJob"]')?.getBoundingClientRect();
      return row && row.y > 0 && row.bottom <= window.innerHeight;
    });
    if (full) {
      for (const width of [320, 1280]) {
        await page.setViewportSize({ width, height: width < 400 ? 680 : 820 });
        await page.emulateMedia({ colorScheme: width < 400 ? 'dark' : 'light' });
        for (const op of all) {
          await detail(op.operationId);
          for (const name of ['请求参数', '返回结构', '错误码', '在线调试']) {
            if (name !== '请求参数') await select(name);
            await layout(page);
            if (op.operationId === 'listAdminUsers' && name === '返回结构') await shot(page, `users-${width}`);
          }
        }
        console.log(`${width}px · ${all.length} operations × 4 tabs checked`);
      }
    }
    assert.deepEqual(requests, [], 'browsing, export and local validation should not call the API');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 375, height: 780 });
    await detail('getArenaCapabilities');
    await select('在线调试');
    await click('发送请求');
    await id('api-status').getByText('HTTP 200', { exact: true }).waitFor();
    assert.equal(JSON.parse(await id('actual-body').textContent()).authenticated, false);
    await shot(page, 'mobile-live');
    await click('查看请求详情');
    assert.ok((await id('actual-request').textContent()).startsWith(`GET ${base}/api/v1/capabilities`));
    await page.setViewportSize({ width: 320, height: 680 });
    await layout(page);
    await shot(page, 'mobile-request');
    await page.setViewportSize({ width: 375, height: 780 });
    await click('查看响应头');
    assert.equal(await id('actual-request').count(), 0);
    assert.match(await id('actual-headers').textContent(), /X-Request-Id/);
    await detail('listQueues');
    await select('在线调试');
    await click('发送请求');
    await id('api-status').getByText('HTTP 401', { exact: true }).waitFor();
    assert.equal(JSON.parse(await id('actual-body').textContent()).code, 'AUTH_REQUIRED');
    assert.ok(requests.every(([method]) => method === 'GET'));
    await detail('getArenaCapabilities');
    await select('在线调试');
    const delayed = Promise.withResolvers();
    const target = '**/api/v1/capabilities';
    await page.route(target, async route => {
      await delayed.promise;
      await route.fulfill({ json: { enabled: false } }).catch(() => {});
    });
    await click('发送请求');
    await click('取消请求');
    delayed.resolve();
    await page.unroute(target);
    await page.getByRole('alert').filter({ hasText: '已取消请求' }).waitFor();
    await button(page, '发送请求').waitFor();
    assert.equal(await id('api-status').count(), 0);
    await click('发送请求');
    await id('api-status').getByText('HTTP 200', { exact: true }).waitFor();
    if (state) {
      const { verifyNative } = await import('./documents/native-api.mjs');
      await verifyNative(spec, state);
      await exercise({ page, state, requests, detail, click, select, id });
    }
    assert.deepEqual(errors, []);
    console.log('Verified guest reference, no automatic requests, download, links, nested fields, validation, HTTP 200 and 401.');
  } catch (error) {
    process.exitCode = 1;
    console.error('Failed at', page.url(), errors.slice(0, 2));
    await shot(page, 'failure');
    throw error;
  } finally { await browser.close(); }
});

// The only path that submits data uses a disposable DB, users, room hub, API and Worker.
async function exercise({ page, state, requests, detail, click, select, id }) {
  const checkSchema = schemaCheck(spec);
  const { password, db } = state;
  const next = randomUUID(), replacement = randomUUID();
  const { waitFor } = await import('../../chess-admin/test/stack.mjs');
  const seen = new Set();
  const extra = new Set([password, next, replacement]);
  const checks = async () => {
    const text = await page.evaluate(() => [document.body.innerText, location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join('\n'));
    for (const secret of extra) assert.ok(!text.includes(secret), 'a sensitive value was rendered or persisted');
  };
  async function call(name, fields = {}, status = 200, cancelFirst = false) {
    const op = all.find(x => x.operationId === name);
    const verb = Object.values(spec.paths).flatMap(Object.entries).find(([, x]) => x === op)[0];
    const ws = op['x-transport'] === 'websocket';
    await detail(name);
    await select('在线调试');
    for (const [field, value] of Object.entries(fields)) {
      const el = id('input-' + field);
      if (/password|authorization/i.test(field)) assert.equal(await el.getAttribute('type'), 'password');
      await el.fill(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    }
    const before = requests.filter(([method]) => method !== 'GET').length;
    const route = Object.entries(spec.paths).find(([, methods]) => methods[verb] === op)[0]
      .replace(/\{(\w+)\}/g, (_, key) => fields[key]);
    const response = !ws && page.waitForResponse(res => res.request().method() === verb.toUpperCase()
      && new URL(res.url()).pathname === '/api/v1' + route).catch(() => undefined);
    await click(ws ? '测试握手' : '发送请求');
    if (verb !== 'get') {
      await button(page, '确认发送').waitFor();
      await checks();
      assert.equal(requests.filter(([method]) => method !== 'GET').length, before);
      if (cancelFirst) {
        await shot(page, 'confirm');
        await click('取消发送');
        await button(page, '确认发送').waitFor({ state: 'hidden' });
        assert.equal(requests.filter(([method]) => method !== 'GET').length, before);
        await click('发送请求');
      }
      await click('确认发送');
    }
    await id('api-status').waitFor();
    const actual = await id('api-status').textContent();
    assert.equal(actual, `HTTP ${status}`, `unexpected status on ${name}: ${actual}`);
    if (response) {
      const res = await response;
      assert.ok(res, `No HTTP response for ${name}`);
      if (op.requestBody) checkSchema(name, 'request', res.request().postDataJSON());
      if (![204, 304].includes(status)) {
        const received = await res.json();
        checkSchema(name, String(status), received);
        if (status >= 400) assert.ok(Object.hasOwn(op.responses[status]['x-errors'], received.code), `${name} unexpected error code`);
      }
      await click('查看请求详情');
      const requestText = await id('actual-request').textContent();
      assert.ok(requestText.startsWith(`${verb.toUpperCase()} ${res.url()}`));
      await checks();
      if (name === 'createSession' || name === 'readRoomGame') {
        await click('复制请求详情');
        await page.getByText('已复制').waitFor();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        assert.ok(copied.replaceAll('\r\n', '\n') === requestText && requestText.includes('[已隐藏]'));
      }
      await click('收起请求详情');
    }
    await checks();
    await layout(page);
    if (['createQueue', 'listAdminUsers', 'connectRoom'].includes(name)) await shot(page, name);
    seen.add(name);
    if (status === 204 || status === 304 || ws) return;
    return JSON.parse(await id('actual-body').textContent());
  }

  await page.setViewportSize({ width: 1280, height: 850 });
  assert.equal((await call('getAdminSession')).authenticated, false);
  await call('listAdminUsers', {}, 401);
  await call('registerAccount', { username: 'doc-reader', password }, 204);
  await call('createSession', { username: 'doc-reader', password }, 204);
  await call('updateAccountProfile', { body: { nickname: '文档联调', avatar: null } }, 200, true);
  assert.equal((await call('getArenaCapabilities')).account.nickname, '文档联调');
  await call('listWorkers', {}, 403);
  await call('changeAccountPassword', { currentPassword: password, newPassword: next }, 204);
  await call('deleteSession', {}, 204);
  await call('createSession', { username: 'alice', password }, 204);
  const caps = await call('getArenaCapabilities');
  assert.ok(caps.account.isAdmin && caps.scheduler.operator);
  assert.equal(caps.scope, '[已隐藏]');
  await call('listAdminUsers', {}, 401);
  const admin = await call('createAdminSession', { username: 'alice', password });
  assert.equal(admin.scope, '[已隐藏]');
  assert.equal(admin.mustChangePassword, false);
  const users = await call('listAdminUsers', { q: '联调', size: '3' });
  assert.equal(users.total, 1);
  assert.equal(users.items[0].username, 'doc-reader');
  await call('resetUserPassword', { id: users.items[0].id, username: users.items[0].username, newPassword: replacement });
  assert.ok((await call('listAdminEvents')).items.some(row => row.action === 'RESET_PASSWORD'));
  console.log('Verified separate game and management sessions, protected POST/PATCH/DELETE, redaction and audit.');

  const queue = await call('createQueue', {}, 201);
  const queueId = queue.id;
  const data = { queueId, taskType: 'statistics', domain: 'compute', executorRequirement: { capabilities: ['NUMERIC'] },
    timeoutMs: 5000, payload: { values: [1, 2, 3, 4, 5] } };
  await call('changeQueue', { queueId, body: { weight: 3 } });
  assert.equal((await call('pauseQueue', { queueId })).status, 'PAUSED');
  assert.equal((await call('listQueues', { domain: 'compute' }))[0].id, queueId);
  const task = await call('submitTask', { body: data }, 201);
  assert.equal((await call('listTasks', { queueId, limit: '1' }))[0].taskId, task.taskId);
  const job = (await call('listAdminJobs', { q: task.taskId, kind: 'task' })).items[0];
  await call('stopAdminJob', { id: task.taskId, body: { kind: job.kind, version: job.version } });
  const queued = await call('submitTask', { body: data }, 201);
  assert.equal((await call('cancelTask', { taskId: queued.taskId })).status, 'CANCELLED');
  await call('retryTask', { taskId: queued.taskId }, 409);
  await call('resumeQueue', { queueId });
  const { taskId } = await call('submitTask', { body: data }, 201);
  await waitFor(async () => (await db.task.findUnique({ where: { taskId } }))?.status === 'SUCCEEDED');
  assert.equal((await call('getTask', { taskId })).result.resultPayload.sum, 15);
  assert.ok((await call('getAttempts', { taskId })).length);
  assert.ok((await call('getEvents', { taskId })).length);
  const slow = await call('submitTask', { body: { ...data, timeoutMs: 90, payload: { values: [1], delayMs: 900 }, retryPolicy: { maxAttempts: 1 } } }, 201);
  await waitFor(async () => (await db.task.findUnique({ where: { taskId: slow.taskId } }))?.status === 'TIMEOUT');
  assert.equal((await call('retryTask', { taskId: slow.taskId })).status, 'QUEUED');
  await waitFor(async () => (await db.task.findUnique({ where: { taskId: slow.taskId } }))?.attemptCount === 2);
  assert.equal((await call('getQueueSummary', { queueId })).weight, 3);
  await call('stopQueue', { queueId });
  assert.equal((await call('listWorkers')).length, 4);
  const { executorId } = (await call('listExecutors')).find(ex => ex.executorType === 'STATISTICS');
  await call('listInstances', { executorId });
  await call('disableExecutor', { executorId });
  await call('enableExecutor', { executorId });
  await call('getResources');
  console.log('Verified real queue, Worker result, task actions, conflicts, executor state and admin stop.');

  const engine = { engine: 'js', threads: 1, timeMs: 400 };
  const batch = await call('createBatch', { body: { A: engine, B: engine, judge: engine, games: 2, maxPlies: 60, alternate: true } }, 201);
  const batchId = batch.id;
  await call('controlBatch', { batchId, body: { action: 'pause', controlVersion: batch.controlVersion } });
  assert.equal((await call('listBatches', { limit: '2' })).items[0].id, batchId);
  const snapshot = await call('getBatch', { batchId });
  await call('getBatch', { batchId, 'If-None-Match': `"${batchId}-${snapshot.batch.revision}"` }, 304);
  await call('listGameSteps', { batchId, number: '1', through: '0' });
  const rooms = await call('listRooms', { role: 'player', offset: '0' });
  assert.equal(rooms.total, 0);
  assert.deepEqual(rooms.items, []);
  const room = await call('createRoom', { body: { settings: { hostColor: 'red' } } });
  assert.equal(room.resumeToken, '[已隐藏]');
  assert.equal(room.inviteUrl, '[已隐藏]');
  assert.equal((await call('lookupRoom', { code: room.code })).roomId, room.roomId);
  assert.equal((await call('getRoomSession')).seat.roomId, room.roomId);
  assert.equal((await call('createRoomTicket')).ticket, '[已隐藏]');
  await call('connectRoom', {}, 101);
  assert.equal((await call('getRoomSession')).seat.roomId, room.roomId);
  const readToken = 'x'.repeat(43);
  extra.add(readToken);
  await call('readRoomGame', { id: randomUUID(), Authorization: readToken }, 404);
  const record = await playOneMove(state, room.roomId, waitFor);
  extra.add(record.readToken);
  const archive = await call('readRoomGame', { id: record.gameId, Authorization: record.readToken });
  assert.deepEqual(archive.record.moves, [['red', 1, 7, 4, 7]]);
  assert.equal(await id('input-Authorization').inputValue(), '');
  await call('deleteAdminSession', {}, 204);
  assert.ok(!(await call('getAdminSession')).authenticated);
  await call('createAdminSession', { username: 'alice', password });
  await call('changeAdminPassword', { currentPassword: password, newPassword: next }, 204);
  assert.equal((await call('getArenaCapabilities')).authenticated, false);
  assert.equal((await call('getAdminSession')).authenticated, false);
  assert.deepEqual(all.filter(op => !seen.has(op.operationId)), []);
  console.log(`Verified all ${seen.size} operations with isolated accounts, including conditional requests and a live WebSocket handshake.`);
}

// Create a readable game with two disposable players. The explorer's handshake never sends game messages.
async function playOneMove({ origin, password }, roomId, waitFor) {
  const { adminRequest } = await import('../../chess-admin/test/admin-helpers.mjs');
  const send = adminRequest(origin);
  const sockets = [];
  async function player(username) {
    const session = await send('/session', { body: { username, password }, expected: 204 });
    const { data } = await send('/rooms/tickets', { session, body: {} });
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/api/v1/rooms/play', ['xq-rooms-v1', data.ticket]);
    sockets.push(ws);
    const messages = [];
    ws.onmessage = e => messages.push(JSON.parse(e.data));
    const take = (type, id) => waitFor(() => {
      const error = messages.find(m => m.type === 'ERROR');
      if (error) throw Error(`Room fixture ${type} failed with ${error.code}`);
      const i = messages.findIndex(m => m.type === type && (!id || m.requestId === id));
      return i >= 0 && messages.splice(i, 1)[0];
    });
    const command = (type, fields = {}, reply = 'ACK') => {
      const requestId = randomUUID();
      ws.send(JSON.stringify({ type, ...fields, requestId }));
      return take(reply, requestId);
    };
    await waitFor(() => ws.readyState === WebSocket.OPEN);
    ws.send(JSON.stringify({ type: 'JOIN', roomId, role: 'player' }));
    return { take, command };
  }
  try {
    const red = await player('alice');
    await red.take('JOINED');
    const black = await player('bob');
    const { applicationId } = await red.take('APPLICATION');
    await red.command('APPROVE', { applicationId });
    await black.take('JOINED');
    for (const peer of [red, black]) await peer.command('READY', { ready: true, revision: 1 });
    await red.command('START', { revision: 1 });
    const { gameId } = await red.take('START');
    const { initialHash, hash } = spec.paths['/rooms/games/{id}'].get.responses[200].content['application/json'].example;
    for (const peer of [red, black]) await peer.command('START_OK', { gameId, hash: initialHash });
    const { readToken } = await red.take('BEGIN');
    await red.command('MOVE', { gameId, step: 1, from: [1, 7], to: [4, 7], prevHash: initialHash, hash }, 'COMMIT');
    await black.command('RESIGN', { gameId });
    await red.take('FINISH');
    return { gameId, readToken };
  } finally { for (const ws of sockets) ws.close(); }
}
