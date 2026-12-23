import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { capturedKinds, rookUnderCannon } from '../../jieqi-engine/tests/rookSafety.mjs';
import * as source from '../js/engine.ts';
import { batch, executable } from './process.mjs';
import { opening } from './series.mjs';

const base = new URL('../../jieqi-engine/release/jieqiv2/', import.meta.url);
const latest = JSON.parse(readFileSync(new URL('index.json', base), 'utf8')).at(-1);
assert.equal(latest.platform, process.platform, '请在归档的目标平台校验 C++ 行为');
assert.equal(latest.arch, process.arch);
const release = new URL(`v${latest.version}/`, base);
const archived = await import(new URL('jieqiv2.mjs', release));
const binary = fileURLToPath(new URL(process.platform === 'win32' ? 'jieqiv2-ai.exe' : 'jieqiv2-ai', release));
assert.notEqual(executable(), binary, '请先构建开发版本并清除 JIEQIV2_CPP_EXE');
const settings = ['--iterations', '256', '--seed', '917'];
const stable = ({ elapsedMs, ...data }) => data;
const cases = [opening(502, false), opening(502, true), ...capturedKinds.map(rookUnderCannon)];
let game = opening(851213, false);
for (let k = 0; k < 60 && !game.result; ++k) {
  const choices = game.board.flatMap((_, from) => source.legalTargets(game, from).map(to => [from, to]));
  const [from, to] = choices[(31 * k + 19) % choices.length];
  game = source.playMove(game, from, to).game;
  if (k % 5 === 1) cases.push(game);
}
const lines = [];
for (const g of cases) {
  const o = source.observe(g);
  const line = source.nativeInput(o);
  assert.equal(archived.nativeInput(archived.observe(g)), line);
  lines.push(line);
  const options = { iterations: 96, seed: 917 };
  const js = stable(archived.analyze(o, options));
  assert.equal(js.version, latest.version);
  assert.deepEqual(js, stable(source.analyze(o, options)));
  assert.deepEqual(js, stable(await archived.think(o, options)));
}
for (const profile of ['basic', 'static', 'tactical']) {
  const args = [...settings, '--profile', profile];
  const current = batch(args, true), previous = batch(args, true, false, binary);
  try {
    for (const line of lines) {
      const native = stable(await previous.search(line));
      assert.equal(native.version, latest.version);
      assert.equal(native.profile, profile);
      assert.deepEqual(native, stable(await current.search(line)));
    }
  } finally { await Promise.all([current.close(), previous.close()]); }
}
console.log(`${cases.length} 个局面的同步和分片 JS、三档 C++ 已逐项核对源码与归档的协议、候选和搜索统计`);
