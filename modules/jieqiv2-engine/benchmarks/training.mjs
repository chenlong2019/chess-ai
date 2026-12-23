import assert from 'node:assert/strict';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { playMove } from '../../jieqi-engine/rules.ts';
import { nativeInput, observe } from '../js/engine.ts';
import { opening } from './series.mjs';
import { verifiedSeries } from './verify.mjs';

// A training example uses the pre-move view. No identifiers, seeds, opponent's
// private captures, subsequent reveals or terminal board are included as input.
export function* examples(item) {
  let game = opening(item.seed, !!item.record.open);
  for (const [from, to] of item.record.moves) {
    const input = nativeInput(observe(game)).trimEnd();
    const outcome = item.winner === null ? 0 : item.winner === game.turn ? 1 : -1;
    const next = playMove(game, from, to);
    assert.ok(next, '训练棋谱中存在非法着法');
    yield { input, target: { from, to, outcome } };
    game = next.game;
  }
  assert.equal(game.result?.winner, item.winner);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { split: { type: 'string', default: 'all' } } });
  assert.ok(positionals.length === 1 && ['train', 'test', 'all'].includes(values.split),
    '用法 node benchmarks/training.mjs <trace.jsonl> [--split train|test|all]');
  const [path] = positionals;
  const { report: { pairs }, entries } = verifiedSeries(path);
  if (values.split !== 'all') assert.ok(pairs >= 2, '划分训练集和测试集至少需要两对开局');
  // Each opening, including its color reversal, belongs to exactly one split.
  const cutoff = Math.floor(0.8 * pairs) * 2;
  for (const item of entries) {
    if (values.split !== 'all' && values.split !== (item.index < cutoff ? 'train' : 'test')) continue;
    for (const row of examples(item)) {
      if (!process.stdout.write(JSON.stringify(row) + '\n')) await once(process.stdout, 'drain');
    }
  }
}
