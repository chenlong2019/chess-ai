import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import spec from '../../src/documents/generated/openapi.json' with { type: 'json' };
import library from '../../src/documents/generated/library.json' with { type: 'json' };
import { operations, exampleUuid } from '../../src/documents/api/model.ts';
import { describeRequest, displayJson, formFields, initialDraft, prepare, publicDraft, validate } from '../../src/documents/api/request.ts';
import { checkPublic } from './build.mjs';
import { schemaCheck } from './validate-api.mjs';

const all = operations(spec);
const byId = new Map(all.map(o => [o.id, o]));
const values = op => ({ ...initialDraft(op, randomUUID), ...Object.fromEntries(op.params.filter(p => p.schema.format === 'uuid').map(p => [p.name, exampleUuid])),
  number: '1', through: '17', code: '012345', username: 'player01', password: randomUUID(), currentPassword: randomUUID(), newPassword: randomUUID(), Authorization: 'x'.repeat(43) });
const request = (name, overrides = {}) => prepare(byId.get(name), { ...values(byId.get(name)), ...overrides });

test('published specification has 45 HTTP operations and the room upgrade, all bound to the application', () => {
  checkPublic(spec);
  assert.equal(all.length, 46);
  assert.equal(byId.size, all.length);
  assert.deepEqual(all.filter(o => o.method === 'WS').map(o => o.id), ['connectRoom']);
  assert.deepEqual(spec.servers, [{ url: '/api/v1' }]);
  for (const op of all) {
    assert.match(op.path, /^\/api\/v1\/[\w/{}-]+$/);
    assert.ok(op.success.length && op.errors.length && op.group && op.summary && op.access, op.id);
    assert.ok(library.some(doc => doc.id === op.article));
    const expected = Array.from(op.path.matchAll(/\{(\w+)\}/g), m => m[1]);
    assert.deepEqual(op.params.filter(p => p.in === 'path' && p.required).map(p => p.name), expected);
    for (const reply of op.success) {
      if (reply.schema) assert.ok(reply.examples.length, op.id);
      else assert.ok(['101', '204', '304'].includes(reply.status));
    }
    if (op.admin && op.access === 'admin') assert.ok(op.params.some(p => p.name === 'X-XQ-Admin-Scope' && p.required));
    if (op.method === 'POST' || op.method === 'PATCH') assert.ok(op.schema);
    const assembled = request(op.id);
    assert.ok(assembled.path.startsWith('/api/v1/') && !assembled.path.includes('{'));
    if (op.schema) assert.equal(assembled.headers['Content-Type'], 'application/json');
    if (op.id !== 'readRoomGame') assert.equal(assembled.headers.Authorization, undefined);
  }
  for (const doc of library) for (const section of doc.sections) {
    if (!section.operation) continue;
    const op = byId.get(section.operation);
    assert.equal(section.blocks[0].text, `${op.method} ${op.path}`);
    assert.equal(doc.id, op.article);
  }
});

test('every displayed body, response and parameter example matches its exported JSON Schema', () => {
  const check = schemaCheck(spec);
  for (const op of Object.values(spec.paths).flatMap(path => Object.values(path))) {
    const name = op.operationId;
    op.parameters.forEach((p, i) => {
      if (p.example !== undefined || p.schema.default !== undefined) check(name, i, p.example ?? p.schema.default);
      else assert.ok(!p.required || p.in === 'header', `${name} missing example for ${p.name}`);
    });
    if (op.requestBody) check(name, 'request', op.requestBody.content['application/json'].example);
    for (const [status, response] of Object.entries(op.responses)) {
      const media = response.content?.['application/json'];
      if (!media || status === 'default') continue;
      assert.ok((media.example !== undefined) !== !!media.examples, `${name} ${status} needs examples`);
      if (media.examples) for (const example of Object.values(media.examples)) check(name, status, example.value);
      else check(name, status, media.example);
      if (response['x-errors']) assert.ok(Object.hasOwn(response['x-errors'], media.example.code), `${name} ${status} error code`);
    }
  }
  assert.equal(byId.get('getAdminSession').success[0].examples[1].value.mustChangePassword, false);
  assert.equal(byId.get('getTask').success[0].examples[0].value.result.resultPayload.sum, 15);
  assert.equal(byId.get('pauseQueue').success[0].examples[0].value.status, 'PAUSED');
  assert.equal(byId.get('enableExecutor').success[0].examples[0].value.enabled, true);
});

test('body, response and conditional references are represented in the explorer', () => {
  const batch = byId.get('createBatch');
  assert.equal(batch.schema.properties.A.properties.threads.const, 1);
  assert.equal(batch.schema.properties.B.properties.engine.enum[0], 'cpp');
  assert.throws(() => validate(batch.schema, { ...batch.example, A: { ...batch.example.A, threads: 2 } }, 'body'), /A.threads/);
  const op = byId.get('submitTask');
  assert.equal(op.schema.then.properties.payload.properties.values.maxItems, 2048);
  assert.equal(op.success[0].schema.properties.result.anyOf[0].properties.error.properties.code.type, 'string');
  assert.throws(() => request(op.id, { body: JSON.stringify({ ...op.example, payload: { values: [] } }) }), /values/);
  assert.throws(() => request(op.id, { body: JSON.stringify({ ...op.example, timeoutMs: 60001 }) }), /60000/);
  assert.deepEqual(byId.get('getBatch').success.map(r => r.status), ['200', '304']);
  assert.equal(byId.get('getArenaCapabilities').success[0].schema.properties.account.properties.isAdmin.type, 'boolean');
  assert.equal(byId.get('listQueues').success[0].schema.items.properties.application.properties.managed.type, 'boolean');
});

test('draft validation preserves leading zeroes and bounds parameters before submission', () => {
  assert.deepEqual(JSON.parse(request('lookupRoom').body), { code: '012345' });
  assert.throws(() => request('lookupRoom', { code: '' }), /邀请/);
  assert.throws(() => request('lookupRoom', { code: '123' }), /code/);
  assert.throws(() => request('listGameSteps', { after: '18' }), /through/);
  assert.throws(() => request('listGameSteps', { through: '' }), /through/);
  assert.throws(() => request('listAdminJobs', { page: '-1' }), /page/);
  assert.throws(() => request('listAdminJobs', { state: 'none' }), /state/);
  assert.throws(() => request('changeQueue', { body: '{}' }), /至少/);
  assert.throws(() => request('createQueue', { body: 'not json' }), /JSON/);
  assert.throws(() => request('createRoom', { body: '{"settings":{"stepSeconds":5}}' }), /加时/);
  assert.throws(() => request('submitTask', { body: JSON.stringify({ ...byId.get('submitTask').example, metadata: { label: '棋'.repeat(11000) } }) }), /32 KiB/);
  assert.throws(() => request('resetUserPassword', { newPassword: 'short' }), /newPassword/);
  assert.throws(() => request('listBatches', { limit: '999' }), /50/);
});

test('only declared path/query/header fields affect transports and sensitive data stays out of display text', () => {
  const { path, headers } = request('listAdminUsers', { q: '昵称 & X=1', 'X-XQ-Admin-Scope': 'override', host: 'elsewhere', Cookie: 'override' });
  assert.equal(new URL(path, 'https://example.invalid').searchParams.get('q'), '昵称 & X=1');
  assert.deepEqual(headers, { Accept: 'application/json' });
  for (const bad of ['..', 'https://example.invalid', '../users', '/admin/session', 'abc#d']) assert.throws(() => request('getTask', { taskId: bad }), /UUID/);
  assert.throws(() => request('getBatch', { 'If-None-Match': 'bad\r\nvalue' }), /ASCII/);
  assert.throws(() => request('readRoomGame', { Authorization: 'incomplete' }), /凭据/);
  const marker = randomUUID();
  assert.doesNotMatch(displayJson({ nested: [{ password: marker, scope: marker, accessToken: marker, invitation: { inviteToken: marker },
    inviteUrl: marker, readToken: marker, ticket: marker, resumeToken: marker, authorization: marker, message: `Bearer ${marker}` }] }), new RegExp(marker));
  assert.ok(displayJson({ value: 'x'.repeat(100000) }).endsWith('截断显示'));
  assert.equal(JSON.parse(displayJson({ mustChangePassword: true })).mustChangePassword, true);
  assert.ok(!displayJson({ mustChangePassword: marker }).includes(marker));
  const info = describeRequest('POST', 'https://example.invalid/api/v1/tasks', {
    Authorization: marker, 'Idempotency-Key': marker, Cookie: marker, 'X-XQ-Admin-Scope': marker,
    'Content-Type': 'application/json',
  }, JSON.stringify({ username: 'demo', password: marker, nested: { token: marker } }));
  assert.ok(!info.includes(marker) && info.includes('demo') && info.includes('Content-Type: application/json'));
  assert.throws(() => checkPublic({ example: { accessToken: marker } }), /非公开/);
  for (const op of all.filter(o => formFields(o).length)) {
    const draft = initialDraft(op, randomUUID);
    assert.equal(draft.body, undefined);
    assert.equal(draft.password, undefined);
  }
});

test('returning from reference tabs retains only ordinary inputs, including the original retry key', () => {
  const op = byId.get('submitTask');
  const key = randomUUID();
  const draft = { body: JSON.stringify({ ...op.example, timeoutMs: 8000 }), 'Idempotency-Key': key };
  assert.deepEqual(publicDraft(op, draft), draft);
  const secret = randomUUID();
  for (const body of [JSON.stringify({ metadata: { api_key: secret } }), `{"password":"${secret}`]) {
    const kept = publicDraft(op, { ...draft, body });
    assert.deepEqual(JSON.parse(kept.body), op.example);
    assert.equal(kept['Idempotency-Key'], key);
  }
  assert.deepEqual(publicDraft(byId.get('resetUserPassword'), { id: 'target', newPassword: secret, username: 'name' }), { id: 'target', username: 'name' });
  assert.deepEqual(publicDraft(byId.get('readRoomGame'), { id: 'game', Authorization: secret }), { id: 'game' });
});
