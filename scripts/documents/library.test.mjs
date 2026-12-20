import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { checkPublic, readSource } from './build.mjs';
import { catalog, illustrations } from './catalog.mjs';
import { contract } from './contracts.mjs';
import { excerpt, markdown } from './markdown.mjs';

const docs = JSON.parse(await readFile(new URL('../../src/documents/generated/library.json', import.meta.url), 'utf8'));
const byId = new Map(docs.map(doc => [doc.id, doc]));
const blocks = id => byId.get(id).sections.flatMap(section => section.blocks);

test('the checked-in edition is self-contained and matches the publication list', () => {
  assert.deepEqual(docs.map(d => [d.category, d.id, d.title, d.summary]),
    catalog.flatMap(([category, entries]) => entries.map(([id, title, summary]) => [category, id, title, summary])));
  assert.equal(byId.size, docs.length);
  for (const doc of docs) {
    checkPublic(doc);
    assert.ok(doc.sections.length && doc.sections.every(s => s.title && s.blocks.length));
    for (const target of doc.related) assert.ok(byId.has(target) && target !== doc.id);
    for (const block of [...doc.intro, ...blocks(doc.id)]) {
      assert.ok(['table', 'heading', 'text', 'code', 'quote', 'image'].includes(block.type));
      if (block.type === 'image') assert.ok(doc.id === 'multiplayer' && Object.hasOwn(illustrations, block.name));
      if (block.type === 'table') {
        assert.ok(block.rows.length > 1);
        for (const row of block.rows) assert.ok(row.length === block.rows[0].length && row.every(cell => typeof cell === 'string'));
      } else assert.ok(block.text.trim(), `${doc.id} has empty ${block.type}`);
    }
  }
});

test('source access is allowlisted and exact section selection fails closed', async () => {
  await assert.rejects(readSource('../.env'), /公开清单/);
  await assert.rejects(readSource('admin/docs/private-git.md'), /公开清单/);
  const source = '\uFEFF# Test\r\n## Public\r\nOK\r\n### Hidden\r\nsecret\r\n## Next\r\nend\r\n## Private\r\nno';
  assert.equal(excerpt(source, { from: 'Public', until: 'Private', omit: [['Hidden', 'Next']] }).replace(/\n+/g, '\n'), '## Public\nOK\n## Next\nend');
  assert.throws(() => excerpt(source, { until: 'Missing' }), /边界/);
  assert.throws(() => excerpt(`${source}\n## Private`, { until: 'Private' }), /重名/);
  assert.throws(() => excerpt(source, { from: 'Private', until: 'Public' }), /范围/);
  for (const text of ['192.0.2.1', 'ssh-ed25519', 'postgresql://', 'C:\\private', '/internal/ready', 'node dist/admin.js',
    'Bearer placeholder_not_real', 'password="example-only"', '<script>', '#chatgpt-mermaid']) {
    assert.throws(() => checkPublic({ nested: [text] }), /非公开/);
  }
  assert.doesNotMatch(JSON.stringify(docs), /本机验证|发布和回滚|服务器权限|生产发布记录|私有 Git|\.ssh\//);
});

test('links cannot inject markup, fetch attachments or open an external site', () => {
  const design = byId.get('multiplayer');
  assert.deepEqual([...design.intro, ...blocks('multiplayer')].filter(b => b.type === 'image').map(b => b.name), Object.keys(illustrations));
  const doc = markdown('# Test\n\n[internal](ok.md) and [link](https://example.test/)\n\n<script>bad()</script>\n\n![picture](secret.png)',
    'test', 'docs/test.md', new Map([['docs/ok.md', 'ok']]));
  assert.deepEqual(doc.related, ['ok']);
  assert.doesNotMatch(JSON.stringify(doc), /https:|secret.png|script|bad\(\)/);
});

test('fixed-width tables and plain-text reports retain their cells and chapters', () => {
  const tables = blocks('scheduler').filter(b => b.type === 'table');
  assert.equal(tables.length, 22);
  assert.deepEqual(tables[0].rows[1], ['后端框架', 'NestJS']);
  assert.deepEqual(tables[4].rows[1], ['taskId', 'UUID', '是', '全局任务 ID']);
  const dialog = blocks('controls').find(b => b.rows?.[0][0] === '弹窗 / 提示');
  assert.equal(dialog.rows.length, 9);
  assert.equal(dialog.rows.at(-1)[0], '保存失败提示');
  assert.equal(byId.get('root-verification').sections.length, 13);
  assert.ok(blocks('root-verification').some(b => b.rows?.some(row => row.includes('rootVerifyBudgetRatio'))));
});

test('OpenAPI renders operations once, with inherited parameters, bodies, responses and schemas', () => {
  for (const [id, count, schemas] of [['api-arena', 11, 17], ['api-scheduler', 20, 19]]) {
    const endpoints = blocks(id).filter(block => block.lang === 'http').map(b => b.text);
    assert.equal(new Set(endpoints).size, count);
    assert.equal(endpoints.length, count);
    assert.equal(byId.get(id).sections.length, count + schemas);
    assert.ok(endpoints.every(e => /^(GET|POST|PATCH|DELETE) \/api\/v1\//.test(e)));
  }
  const arena = byId.get('api-arena').sections.find(s => s.blocks[0].text.endsWith('/games/{number}/steps'));
  assert.ok(arena.blocks.some(b => b.rows?.some(row => row[0] === 'batchId')));
  const submit = byId.get('api-scheduler').sections[0].blocks;
  assert.ok(submit.some(b => b.rows?.some(row => row[0] === '201' && row[2] === 'Task')));
  assert.ok(submit.some(b => b.lang === 'json' && JSON.parse(b.text).properties?.taskType));
  assert.throws(() => contract({ servers: [{ url: '/api/v1' }], components: { schemas: {} }, paths: {
    '/a': { get: { parameters: [{ $ref: 'other.yaml' }] } },
  } }), /引用/);
});
