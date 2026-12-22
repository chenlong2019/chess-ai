// Both archived JS referees redeal from the seed and replay every move.
// Exact engine decisions are checked separately by reproduce-first.mjs.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import * as old from '../../../modules/jieqi-engine/release/v2.1.0/jieqi.mjs';
import * as current from '../../../modules/jieqi-engine/release/v2.2.0/jieqi.mjs';

const file = name => new URL(name, import.meta.url);
const read = name => readFileSync(file(name), 'utf8').trim().split('\n').map(JSON.parse);
const colors = ['red', 'black'];
const round = value => Math.round(value * 100) / 100;
const median = numbers => {
  const a = numbers.slice().sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
};
const rate = points => points.reduce((s, p) => s + p, 0) / points.length;
function record(points) {
  const count = x => points.filter(p => p === x).length;
  return { wins: count(1), draws: count(.5), losses: count(0), scorePct: round(100 * rate(points)) };
}
function interval(scores) {
  const mean = rate(scores), n = scores.length;
  const margin = 1.96 * Math.sqrt(scores.reduce((s, p) => s + (p - mean) ** 2, 0) / (n * (n - 1)));
  return [round(100 * (mean - margin)), round(100 * (mean + margin))];
}
function paired(points) {
  const scores = points.red.map((p, i) => (p + points.black[i]) / 2);
  return { pairs: scores.length, ...record([...points.red, ...points.black]), pairedApprox95Pct: interval(scores),
    red: record(points.red), black: record(points.black) };
}
function start(rules, seed, open, turn) {
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const g = rules.createAIGame(open ? { ...rules.defaultAI, open: true } : rules.defaultAI, random);
  return { ...g, turn, keys: [turn + g.keys[0].slice(-90)] };
}
function replay(row, open, turn, moves) {
  let a = start(old, row.seed, open, turn), b = start(current, row.seed, open, turn);
  assert.deepEqual(a.deal, b.deal);
  if (row.trace) assert.deepEqual(row.deal, a.deal);
  if (row.compared) {
    const count = a.board.reduce((s, _, i) => s + old.legalTargets(a, i).length, 0);
    assert.equal(row.compared, count);
  }
  const taken = a.board[moves[0][1]]?.kind;
  for (const [from, to] of moves) {
    a = old.playMove(a, from, to)?.game;
    b = current.playMove(b, from, to)?.game;
    assert.ok(a && b, `非法着法 ${row.seed} ${turn} ${from}-${to}`);
    assert.equal(a.keys.at(-1), b.keys.at(-1));
    assert.equal(a.quietPlies, b.quietPlies);
    assert.equal(a.check, b.check);
    assert.deepEqual(a.result, b.result);
  }
  assert.ok(a.result && a.result.reason === row.reason);
  if (row.trace) {
    const saved = current.saveGame(b);
    assert.equal(old.saveGame(old.restoreGame(saved)), saved);
    assert.equal(current.saveGame(current.restoreGame(saved)), saved);
  } else assert.equal(a.result.winner, row.winner);
  return { taken, winner: a.result.winner };
}
const point = (winner, side) => winner === null ? .5 : winner === side ? 1 : 0;
function timed(open, firstSeed, pairs) {
  const games = read(open ? 'open.jsonl' : 'hidden.jsonl');
  assert.equal(games.length, 2 * pairs);
  const points = { red: [], black: [] }, reasons = {}, byVersion = { '2.1.0': [], '2.2.0': [] };
  let plies = 0;
  for (const [i, row] of games.entries()) {
    const { seed, side, trace, version, opponent } = row;
    assert.equal(seed, firstSeed + Math.floor(i / 2));
    assert.equal(side, colors[i % 2]);
    assert.equal(row.open, open ? true : undefined);
    assert.equal(version, '2.2.0');
    assert.equal(opponent, '2.1.0');
    assert.equal(row.plies, trace.length);
    const { winner } = replay(row, open, 'red', trace);
    const result = point(winner, side);
    assert.equal(row.result, result === 1 ? 'wins' : result ? 'draws' : 'losses');
    points[side].push(result);
    reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
    for (const [n, move] of trace.entries()) {
      assert.ok(move.length === 5 && move.every(Number.isSafeInteger));
      const [, , depth, score, ms] = move;
      // 预算是请求值。线程切换可能让实际墙钟时间略超，保留原始耗时并单列统计。
      assert.ok(depth >= 1 && depth <= 16 && Math.abs(score) < 100000 && ms >= 0);
      byVersion[colors[n % 2] === side ? version : opponent].push({ depth, ms, first: n === 0 });
      ++plies;
    }
  }
  const engines = {};
  for (const [v, d] of Object.entries(byVersion)) {
    engines[v] = { moves: d.length, medianDepth: median(d.map(m => m.depth)), firstMoveDepth: median(d.filter(m => m.first).map(m => m.depth)),
      medianMs: median(d.map(m => m.ms)), maxMs: Math.max(...d.map(m => m.ms)), overBudget: d.filter(m => m.ms > 1000).length };
  }
  return { firstSeed, games: games.length, plies, budgetMs: 1000, ...paired(points), reasons, engines };
}
function firstMove(rows, version) {
  const games = rows.filter(row => row.version === version), points = { red: [], black: [] };
  let plies = 0, captures = 0, rooks = 0, compared = 0;
  assert.equal(games.length, 256);
  for (const [i, row] of games.entries()) {
    assert.equal(row.seed, 681053 + Math.floor(i / 2));
    assert.equal(row.turn, colors[i % 2]);
    assert.ok(row.compared > 0);
    const { taken, winner } = replay(row, true, row.turn, row.moves);
    points[row.turn].push(point(winner, row.turn));
    plies += row.moves.length;
    if (taken) ++captures;
    if (taken === 'rook') ++rooks;
    compared += row.compared;
  }
  return { games: games.length, plies, ...paired(points), firstMoveCaptures: captures, firstMoveRookCaptures: rooks, compared };
}
const first = read('first.jsonl');
assert.equal(first.length, 512);
const firstMover = { '2.1.0': firstMove(first, '2.1.0'), '2.2.0': firstMove(first, '2.2.0') };
// The four games for a seed form one observation of the change in first-move advantage.
const differences = Array(128).fill(0);
for (const row of first) differences[row.seed - 681053] += (row.version === '2.2.0' ? .5 : -.5) * point(row.winner, row.turn);
const firstMoverChange = { percentagePoints: round(100 * rate(differences)), pairedApprox95: interval(differences) };
const open = timed(true, 964021, 80), hidden = timed(false, 530078, 40);
const groups = [open, hidden, ...Object.values(firstMover)];
const total = key => groups.reduce((n, g) => n + g[key], 0);
const summary = { games: total('games'), plies: total('plies'), open, hidden, firstMover, firstMoverChange };
if (process.argv.includes('--write')) writeFileSync(file('summary.json'), JSON.stringify(summary, null, 2) + '\n');
else assert.deepEqual(JSON.parse(readFileSync(file('summary.json'), 'utf8')), summary);
console.log(`两版裁判核对了 ${summary.games} 盘共 ${summary.plies} 手，发牌、逐手局面、终局及分组统计一致。`);
