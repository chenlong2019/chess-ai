import test from 'node:test';
import assert from 'node:assert/strict';
import * as v20 from './release/v2.0.0/jieqi.mjs';
import { analyze, positionForAI } from './ai/engine.ts';
import { evaluator, WIN } from './ai/evaluation.ts';
import { playMove } from './rules.ts';
import { everyMove, minimaxCases, tactics } from './tests/openOracle.mjs';

const fixed = { maxDepth: 3, now: () => 0 };
const contains = (winning, move) => winning.some(([from, to]) => move.from === from && move.to === to);

test('随机含士象残局，以裁判穷举的三手胜着全集核验全明搜索，另含无解对照', () => {
  const totals = { red: 0, black: 0, controls: 0, before: { red: 0, black: 0 }, after: { red: 0, black: 0 } };
  const required = { advisor: 0, elephant: 0 };
  for (const { game, winning } of tactics()) {
    const input = positionForAI(game);
    const report = analyze(input, fixed);
    assert.ok(report.complete && report.fullDepth === report.depth);
    assert.equal(report.stats.chanceCuts, 0);
    const proven = report.candidates.filter(c => c.score >= WIN - 3);
    assert.equal(proven.length, winning.length);
    assert.ok(proven.every(c => contains(winning, c)));
    if (!winning.length) {
      totals.controls++;
      assert.ok(report.score < WIN - 3);
      continue;
    }
    const old = v20.analyze(input, fixed);
    const side = game.turn;
    totals[side]++;
    if (side === 'red') for (const kind of Object.keys(required)) {
      if (winning.every(([from]) => game.board[from].kind === kind)) ++required[kind];
    }
    if (contains(winning, old.best)) totals.before[side]++;
    assert.equal(report.score, WIN - 3);
    assert.ok(contains(winning, report.best));
    totals.after[side]++;
  }
  assert.equal(totals.controls, 80);
  assert.deepEqual(required, { advisor: 12, elephant: 2 });
  assert.deepEqual(totals.after, { red: 160, black: 160 });
  console.log('三手胜着与无解对照', JSON.stringify({ ...totals, required }));
});

// 不使用置换表、走法排序或 Alpha-Beta。只共用裁判、叶子评分和战术延伸规则。
function exhaustive(game, evaluate, us, depth, ply) {
  const stand = evaluate(game, ply).fixed;
  if (game.result || ply === depth + 3) return stand;
  const capturesOnly = ply >= depth && !game.check;
  const values = capturesOnly ? [stand] : [];
  for (const move of everyMove(game, capturesOnly)) {
    values.push(exhaustive(playMove(game, ...move).game, evaluate, us, depth, ply + 1));
  }
  return game.turn === us ? Math.max(...values) : Math.min(...values);
}

test('全明每个根着和对手应手的分数与无剪枝 minimax 相同，含吃子延伸与强制应将', () => {
  let checked = 0;
  for (const { game, depth } of minimaxCases()) {
    const us = game.turn;
    const evaluate = evaluator(us, true);
    const report = analyze(positionForAI(game), { now: () => 0, maxDepth: depth });
    assert.equal(report.fullDepth, depth);
    assert.ok(report.complete);
    const values = [];
    for (const [from, to] of everyMove(game)) {
      const child = playMove(game, from, to).game;
      const expected = exhaustive(child, evaluate, us, depth, 1);
      const candidate = report.candidates.find(c => c.from === from && c.to === to);
      assert.ok(Math.abs(candidate.score - expected) < 1e-7, `${us} ${from} → ${to}: ${candidate.score} ≠ ${expected}`);
      if (!child.result) {
        const { reply } = candidate.branches[0];
        const answer = playMove(child, reply.from, reply.to).game;
        assert.ok(Math.abs(exhaustive(answer, evaluate, us, depth, 2) - expected) < 1e-7);
      }
      ++checked;
      values.push(expected);
    }
    assert.equal(report.candidates.length, values.length);
    assert.ok(Math.abs(report.score - Math.max(...values)) < 1e-7);
  }
  assert.equal(checked, 191);
  console.log(`三至五层逐一核对 ${checked} 个根着及应手`);
});
