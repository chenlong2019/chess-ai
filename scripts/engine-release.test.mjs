import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run } from './engine-release.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const archive = 'modules/jieqi-engine/release';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'engine-release-test-'));
  t.after(() => {
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.ok(root.startsWith(join(tmpdir(), 'engine-release-test-')));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

test('校验现有 JS 和 C++ 产物，拒绝路径越界、旧版本号和缺失的提交号', async () => {
  await run(['verify']);
  await assert.rejects(run(['save', '../', '1.0.0', 'test']), /命令/);
  await assert.rejects(run(['save', 'xiangqi', '../1.0.0', 'test']), /版本号/);
  await assert.rejects(run(['save', 'xiangqi', '0.9.0', 'test']), /禁止覆盖/);
  await assert.rejects(run(['save', 'jieqi', '1.1.0', 'test', '--ref']), /命令/);
});

test('索引能发现文件损坏、单端缺失和未登记的版本目录', async t => {
  const root = fixture(t), folder = join(root, archive);
  cpSync(join(project, archive), folder, { recursive: true });
  const path = join(folder, 'v1.0.0', 'jieqi.mjs');
  appendFileSync(path, 'x');
  await assert.rejects(run(['verify', 'jieqi'], root), /校验失败/);
  rmSync(path);
  await assert.rejects(run(['verify', 'jieqi'], root), /两个编译产物/);
  writeFileSync(join(folder, 'index.json'), '[]');
  await assert.rejects(run(['verify', 'jieqi'], root), /目录与索引不一致/);
});

test('干净目录构建、单端改动、重复检查和编译失败都保留旧版', async t => {
  const root = fixture(t), folder = join(root, archive);
  const src = 'modules/jieqi-engine';
  for (const file of ['ai', 'rules.ts', 'cpp', 'cli', 'CMakeLists.txt']) {
    cpSync(join(project, src, file), join(root, src, file), { recursive: true });
  }
  const command = (...args) => run(args, root);
  const index = () => readFileSync(join(folder, 'index.json'), 'utf8');
  const exe = process.platform === 'win32' ? 'jieqi-ai.exe' : 'jieqi-ai';
  await command('save', 'jieqi', '1.0.9', '初始版本');
  const original = index();
  await command('checkpoint', 'jieqi');
  assert.equal(index(), original);
  await assert.rejects(command('save', 'jieqi', '1.0.9', '重复版本'), /禁止覆盖/);
  await assert.rejects(command('save', 'jieqi', '1.1.0', '相同内容'), /无需重复/);
  const entry = join(root, src, 'ai/engine.ts');
  appendFileSync(entry, '\nexport const releaseProbe = 123;\n');
  await assert.rejects(command('check', 'jieqi'), /算法已变化/);
  await command('checkpoint', 'jieqi');
  await command('check', 'jieqi');
  const [first, second] = JSON.parse(index());
  assert.deepEqual(first, JSON.parse(original)[0]);
  assert.equal(second.version, '1.0.10');
  for (const record of [first, second]) {
    const dir = join(folder, `v${record.version}`);
    assert.deepEqual(readdirSync(dir).sort(), [exe, 'jieqi.mjs'].sort());
    const bundle = await import(pathToFileURL(join(dir, 'jieqi.mjs')).href);
    assert.equal(bundle.releaseProbe, record === second ? 123 : undefined);
  }
  appendFileSync(join(root, src, 'cli/main.cpp'), '\n// Only the native source changed.\n');
  await command('save', 'jieqi', '1.1.0', '仅 C++ 改动');
  const third = JSON.parse(index()).at(-1);
  assert.equal(third.sha256['jieqi.mjs'], second.sha256['jieqi.mjs']);
  assert.deepEqual(readdirSync(join(folder, 'v1.1.0')).sort(), [exe, 'jieqi.mjs'].sort());
  const beforeFailure = index();
  appendFileSync(entry, '\nexport const invalid = ;\n');
  await assert.rejects(command('save', 'jieqi', '2.0.0', '编译失败'), /Build failed/);
  assert.equal(index(), beforeFailure);
  assert.deepEqual(readdirSync(folder).sort(), ['index.json', 'v1.0.10', 'v1.0.9', 'v1.1.0']);
  assert.equal(existsSync(join(root, 'modules/xiangqi-engine')), false, '揭棋归档不应写入象棋模块');
  await command('verify', 'jieqi');
});

test('JQ2 的归档单独校验，旧引擎的版本目录和索引保持独立', async t => {
  const root = fixture(t), folder = join(root, archive);
  cpSync(join(project, archive), folder, { recursive: true });
  const oldIndex = readFileSync(join(folder, 'index.json'), 'utf8');
  const records = JSON.parse(readFileSync(join(folder, 'jieqiv2/index.json'), 'utf8'));
  const first = join(folder, 'jieqiv2', `v${records[0].version}`, 'jieqiv2.mjs');
  await run(['verify', 'jieqiv2'], root);
  await assert.rejects(run(['save', 'jieqiv2', records[0].version, '重复版本'], root), /禁止覆盖/);
  appendFileSync(first, 'x');
  await assert.rejects(run(['verify', 'jieqiv2'], root), /校验失败/);
  await run(['verify', 'jieqi'], root);
  assert.equal(readFileSync(join(folder, 'index.json'), 'utf8'), oldIndex);
});
