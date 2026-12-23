import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze } from '../modules/jieqi-engine/ai/engine.ts';
import { createGame, initialRoles, restoreGame } from '../modules/jieqi-engine/rules.ts';
import { analyze as simulate } from '../modules/jieqiv2-engine/js/engine.ts';
import { readReport, readSimulation } from '../src/jieqi/aiReport.ts';
import { runSearch, searchInput } from '../src/jieqi/aiSearch.ts';
import { automatic, cppIds, engineIds, readEngines } from '../src/jieqi/engineOptions.ts';

const game = createGame(() => 0.999);
const { position } = searchInput(game, 'js');
const { view } = searchInput(game, 'jq2-js');
const classic = analyze(position, { maxDepth: 1 });
const jq2 = simulate(view, { iterations: 120 });
const abortSignal = () => new AbortController().signal;

test('新旧设置逐方恢复，未知值不影响另一方', () => {
  for (const choice of engineIds) assert.deepEqual(readEngines({ red: choice, black: 'js' }), { red: choice, black: 'js' });
  for (const value of [null, undefined, 0, [], {}, { red: 'constructor', black: 1 }]) assert.deepEqual(readEngines(value), automatic);
  assert.deepEqual(readEngines({ red: 'new-engine', black: 'static' }), { red: 'auto', black: 'static' });
});

test('任意引擎在同一公开局面只获取行棋方有权看到的内容', () => {
  const deal = [...initialRoles, ...initialRoles];
  const fromDeal = () => restoreGame(JSON.stringify({ deal, moves: [[64, 1]] }));
  const first = fromDeal();
  [deal[0], deal[1]] = [deal[1], deal[0]];
  const other = fromDeal();
  assert.notEqual(first.moves[0].captured.kind, other.moves[0].captured.kind);
  const hidden = { get() { throw Error('不允许读取对方的暗吃身份、底牌或回滚链'); } };
  Object.defineProperty(first.moves[0].captured, 'kind', hidden);
  Object.defineProperty(first.moves[0], 'before', hidden);
  Object.defineProperty(first, 'deal', hidden);
  for (const id of engineIds) {
    assert.deepEqual(searchInput(first, id), searchInput(other, id));
    assert.doesNotMatch(JSON.stringify(searchInput(first, id)), /"deal"|"before"/);
  }
});

test('显式选择只调用指定引擎，自动模式只使用原时间预算内的剩余时间', async () => {
  const calls = [];
  const cpp = async (profile, body, ms) => {
    calls.push(profile);
    assert.equal(ms, 200);
    assert.ok(body.startsWith(profile === 'cpp' ? 'JQ1 ' : 'JQ2 '));
    return null;
  };
  const js = async (input, ms) => {
    calls.push(input.id);
    assert.ok(ms <= 200 && ms >= 0);
    return 'view' in input ? jq2 : classic;
  };
  for (const id of cppIds) assert.equal(await runSearch(searchInput(game, id), 200, abortSignal(), cpp, js), null);
  for (const id of ['js', 'jq2-js', 'auto']) {
    const result = await runSearch(searchInput(game, id), 200, abortSignal(), cpp, js);
    assert.equal(result.engine, 'TypeScript');
    assert.equal(result.analysis, id === 'jq2-js' ? jq2 : classic);
  }
  assert.deepEqual(calls, [...cppIds, 'js', 'jq2-js', 'cpp', 'auto']);
  const auto = searchInput(game, 'auto');
  const oldApp = await runSearch(auto, 200, abortSignal(), async () => classic.best, js);
  assert.deepEqual(oldApp, { engine: 'C++', analysis: null, best: classic.best });
  const current = await runSearch(auto, 200, abortSignal(), async () => classic, js);
  assert.equal(current.analysis, classic);
  assert.equal(current.engine, 'C++');
  assert.equal(calls.length, cppIds.length + 4);
});

test('取消后迟到结果不会落子或再启动备用引擎', async () => {
  for (const id of engineIds) {
    const c = new AbortController();
    let n = 0;
    const slow = async () => { n++; c.abort(); return id === 'jq2-js' ? jq2 : classic; };
    assert.equal(await runSearch(searchInput(game, id), 500, c.signal, slow, slow), null);
    assert.equal(await runSearch(searchInput(game, id), 500, c.signal, slow, slow), null);
    assert.equal(n, 1);
  }
});

test('拒绝错档、跨格式、损坏的排名和未经模拟的候选，保留真实报告', () => {
  assert.equal(readSimulation(jq2, view, 'jq2-js').analysis, jq2);
  assert.equal(readReport(classic, position, 'TypeScript').analysis, classic);
  assert.equal(readSimulation(jq2, view, 'tactical'), null);
  assert.equal(readSimulation(simulate(view, { timeMs: 0 }), view, 'jq2-js'), null);
  assert.equal(readReport(jq2, position, 'C++'), null);
  const badClassic = structuredClone(classic);
  badClassic.candidates[0].visits = 5;
  assert.equal(readReport(badClassic, position, 'C++'), null);
  for (const damage of [
    r => { r.engine = 'jieqiv2'; }, r => { r.cancelled = true; }, r => { r.depth = 17; },
    r => { r.candidates[0].provenLoss = 'yes'; }, r => { r.candidates[0].mean = NaN; },
    r => { r.candidates[0].from = -1; }, r => { r.candidates[0].visits++; }, r => { r.candidates.pop(); },
    r => { r.candidates[1] = r.candidates[0]; }, r => { r.candidates[1].provenWin = true; },
    r => { r.candidates.reverse(); r.best = r.candidates[0]; },
  ]) {
    const corrupt = structuredClone(jq2);
    damage(corrupt);
    assert.equal(readSimulation(corrupt, view, 'jq2-js'), null, damage.toString());
  }
});
