// 从固定种子再发牌，用两个版本的实战裁判重走所有对局，并按同牌换色的配对统计。
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import * as previous from '../../../modules/jieqi-engine/release/v2.0.0/jieqi.mjs';
import { createAIGame, createOpenGame, defaultAI, playMove, restoreGame } from '../../../modules/jieqi-engine/release/v2.1.0/jieqi.mjs';

const local = file => new URL(file, import.meta.url);
const read = file => readFileSync(local(file), 'utf8').trim().split('\n').map(JSON.parse);
const round = n => Number(n.toFixed(2));
const randomFor = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const eligible = new Map();
const median = numbers => {
  const a = [...numbers].sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
};
function summarize(games, firstSeed, count) {
  const pairs = new Map();
  let plies = 0, wins = 0, draws = 0, losses = 0;
  const reasons = {};
  for (const { seed, side, moves, end, outcome, open, deal } of games) {
    assert.ok(Number.isInteger(seed) && seed >= firstSeed && seed < firstSeed + count);
    assert.ok(side === 'red' || side === 'black');
    let game = createOpenGame(randomFor(seed));
    if (deal) {
      assert.equal(open, true);
      assert.deepEqual(deal, game.deal);
    }
    if (!eligible.has(seed)) {
      const start = createAIGame({ ...defaultAI, open: true }, randomFor(seed));
      eligible.set(seed, start.keys[0] === game.keys[0]);
    }
    const replay = restoreGame(JSON.stringify({ open: true, deal: game.deal, moves, end }));
    assert.ok(replay?.result && replay.open && replay.moves.every(m => !m.revealed && !m.captured?.wasHidden));
    // V2.0 没有全明发牌入口，从新裁判生成的相同明盘开始。
    let old = game;
    for (const [from, to] of moves) {
      game = playMove(game, from, to).game;
      old = previous.playMove(old, from, to).game;
      assert.equal(game.keys.at(-1), old.keys.at(-1));
      assert.deepEqual(game.result, old.result);
      plies++;
    }
    assert.deepEqual(game.result, replay.result);
    const pair = pairs.get(seed) ?? {};
    assert.equal(pair[side], undefined, '每副牌每种执色只计一次');
    const point = !game.result.winner ? .5 : game.result.winner === side ? 1 : 0;
    assert.equal(outcome, point === 1 ? 'win' : point === 0 ? 'loss' : 'draw');
    if (point === 1) wins++;
    else if (point === 0) losses++;
    else draws++;
    reasons[end] = (reasons[end] ?? 0) + 1;
    pair[side] = point;
    pairs.set(seed, pair);
  }
  assert.equal(games.length, count * 2);
  assert.equal(pairs.size, count);
  // 单独统计第一副牌就符合网页开局条件的完整换色对，保留原始总体作为主结果。
  const playable = [...pairs].filter(([seed]) => eligible.get(seed)).flatMap(([, p]) => [p.red, p.black]);
  const playerOpenings = {
    games: playable.length, wins: playable.filter(p => p === 1).length, draws: playable.filter(p => p === .5).length,
    losses: playable.filter(p => p === 0).length, scorePct: round(playable.reduce((s, v) => s + v, 0) * 100 / playable.length),
  };
  const rates = [...pairs.values()].map(pair => (pair.red + pair.black) / 2);
  const mean = rates.reduce((sum, score) => sum + score, 0) / count;
  const se = Math.sqrt(rates.reduce((s, v) => s + (v - mean) ** 2, 0) / ((count - 1) * count));
  return { firstSeed, pairs: count, games: games.length, plies, wins, draws, losses, scorePct: round(mean * 100),
    pairedApprox95Pct: [round((mean - 1.96 * se) * 100), round((mean + 1.96 * se) * 100)], reasons, playerOpenings };
}

const weights = read('values.jsonl');
const timed = read('search.jsonl');
const trials = {};
let total = 0;
for (const [depth, seed, n, names] of [[3, 262200, 64, ['lift', 'active', 'both', 'high', 'ele', 'low']], [4, 481276, 256, ['lift', 'active']]]) {
  trials[depth] = {};
  for (const name of names) {
    const group = weights.filter(g => g.depthLimit === depth && g.name === name);
    trials[depth][name] = summarize(group, seed, n);
    total += group.length;
  }
}
assert.equal(total, weights.length);
const search = summarize(timed, 727001, 25);
const depth = [[], []], elapsed = [[], []], atOpening = [[], []];
for (const g of timed) {
  assert.ok(g.open && g.deal);
  assert.equal(g.moves.length, g.depth.length);
  assert.equal(g.moves.length, g.timeMs.length);
  for (let i = 0; i < g.moves.length; i++) {
    assert.ok(Number.isInteger(g.depth[i]) && g.depth[i] >= 1 && g.depth[i] <= 16);
    assert.ok(Number.isInteger(g.timeMs[i]) && g.timeMs[i] >= 0 && g.timeMs[i] <= 1000);
    const which = Number((i % 2 === 0) !== (g.side === 'red'));
    depth[which].push(g.depth[i]);
    elapsed[which].push(g.timeMs[i]);
    if (i === 0) atOpening[which].push(g.depth[i]);
  }
}
const details = i => ({ moves: depth[i].length, medianDepth: median(depth[i]), openingMedianDepth: median(atOpening[i]),
  medianMs: median(elapsed[i]), maxMs: Math.max(...elapsed[i]) });
const plies = [...weights, ...timed].reduce((sum, g) => sum + g.moves.length, 0);
const data = { games: total + timed.length, plies, trials, search: { ...search, budgetMs: 1000, full: details(0), selective: details(1) } };
if (process.argv.includes('--write')) writeFileSync(local('summary.json'), JSON.stringify(data, null, 2) + '\n');
else assert.deepEqual(data, JSON.parse(readFileSync(local('summary.json'), 'utf8')));
console.log(`已用 V2.0 和 V2.1 裁判复核 ${data.games} 盘共 ${plies} 手，所有终局和统计一致。`);
