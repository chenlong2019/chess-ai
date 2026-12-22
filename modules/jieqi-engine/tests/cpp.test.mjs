import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createGame, createOpenGame, endGame, legalTargets, playMove, restoreGame, SQUARES } from '../rules.ts';
import { analyze, MAX_DEPTH, positionForAI } from '../ai/engine.ts';
import { nativeInput } from '../ai/native.ts';
import { WIN } from '../ai/evaluation.ts';
import { minimaxCases, tactics } from './openOracle.mjs';
import { assertRookChoice, capturedKinds, rookUnderCannon, swapColors } from './rookSafety.mjs';

const name = process.platform === 'win32' ? 'jieqi-ai.exe' : 'jieqi-ai';
const binary = process.env.JIEQI_CPP_EXE || ['', 'Release/'].map(folder =>
  fileURLToPath(new URL(`../build/release/${folder}${name}`, import.meta.url))).find(path => existsSync(path));
assert.ok(binary, '请先执行 npm run jieqi:build');
const invoke = (input, detailed = true) => spawnSync(binary, detailed ? ['--analyze'] : [], {
  input, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024,
});
function native(position, options, detailed = true) {
  const result = invoke(nativeInput(position, options), detailed);
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return JSON.parse(result.stdout);
}
function close(actual, expected) {
  if (expected === null) assert.equal(actual, null);
  else assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 1e-7, `${actual} ≠ ${expected}`);
}
function compare(game, maxDepth = 2) {
  const position = positionForAI(game);
  const actual = native(position, { timeMs: 10000, maxDepth });
  const expected = analyze(position, { now: () => 0, maxDepth });
  assert.equal(actual.complete, expected.complete);
  assert.equal(actual.fullDepth, expected.fullDepth);
  assert.equal(actual.version, 2);
  assert.equal(actual.engineVersion, expected.engineVersion);
  assert.deepEqual(actual.best, expected.best);
  close(actual.score, expected.score);
  assert.equal(actual.depth, expected.depth);
  if (maxDepth <= 2) assert.equal(actual.nodes, expected.nodes); // 深搜缓存容量不同
  assert.equal(actual.candidates.length, expected.candidates.length);
  for (const [i, c] of actual.candidates.entries()) {
    const e = expected.candidates[i];
    assert.deepEqual([c.from, c.to], [e.from, e.to]);
    close(c.score, e.score);
    assert.equal(c.depth, e.depth);
    assert.equal(c.branches.length, e.branches.length);
    for (const [j, branch] of c.branches.entries()) {
      const target = e.branches[j];
      assert.equal(branch.revealed, target.revealed);
      assert.equal(branch.check, target.check);
      assert.deepEqual(branch.reply, target.reply);
      close(branch.probability, target.probability);
      close(branch.score, target.score);
    }
  }
  if (actual.best) assert.ok(legalTargets(game, actual.best.from).includes(actual.best.to));
  return actual;
}

test('C++ 与 TypeScript 开局全量一致，命令行精简输出只返回落点，协议不含真实底牌', () => {
  const start = createGame(() => 0.999);
  const a = positionForAI(start), b = positionForAI(createGame(() => 0));
  assert.equal(nativeInput(a), nativeInput(b));
  assert.ok(nativeInput(a).startsWith(`JQ1 1000 ${MAX_DEPTH} `));
  assert.equal(nativeInput({ ...a, deal: start.deal }), nativeInput(a));
  const opening = compare(start);
  assert.equal(opening.nodes, 66721);
  assert.deepEqual(native(a, { timeMs: 10000, maxDepth: 2 }, false), opening.best);
  compare(start, 1);
  compare(endGame(start, 'agreement'));
  const next = playMove(playMove(start, 64, 1).game, 25, 88).game;
  compare(next);
  compare({ ...next, quietPlies: 119 });
});

test('C++ 逐着核对揭炮将军、解将、暗吃绝杀、三次重复及长将', () => {
  const deal = [
    'rook', 'horse', 'pawn', 'advisor', 'pawn', 'rook', 'pawn', 'horse', 'elephant', 'elephant', 'advisor', 'cannon', 'cannon', 'pawn', 'pawn',
    'rook', 'cannon', 'advisor', 'elephant', 'rook', 'advisor', 'horse', 'elephant', 'pawn', 'pawn', 'horse', 'cannon', 'pawn', 'pawn', 'pawn',
  ];
  let g = restoreGame(JSON.stringify({ deal, moves: [] }));
  for (const [from, to] of [[70, 7], [31, 40], [84, 76], [40, 44], [7, 8], [44, 89], [64, 1], [89, 87]]) {
    g = playMove(g, from, to).game;
    compare(g);
  }
  assert.equal(g.result.reason, 'mate');
  const repeat = [[72, 81], [17, 8], [81, 72], [8, 17]];
  const checks = [[4, 3], [13, 12], [3, 4], [12, 13]];
  const board = Array(SQUARES).fill(null);
  for (const [at, side, kind] of [[86, 'red', 'king'], [14, 'red', 'rook'], [4, 'black', 'king']]) board[at] = { side, kind, hidden: false };
  for (const [initial, opening, cycle] of [
    [createGame(() => 0.999), [[81, 72], [8, 17]], repeat],
    [{ ...createGame(), board, keys: [] }, [[14, 13]], checks],
  ]) {
    let state = initial;
    for (const [from, to] of [...opening, ...cycle, ...cycle.slice(0, 2)]) state = playMove(state, from, to).game;
    compare(state);
    compare(playMove(state, ...cycle[2]).game);
  }
});

test('C++ 多副牌中残局逐候选、分支概率、双方应手和得分一致', () => {
  let seed = 1234567;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  let positions = 0;
  for (let n = 0; n < 5; ++n) {
    let game = createGame(random);
    for (let ply = 1; ply <= 120 && !game.result; ++ply) {
      const choices = game.board.flatMap((_, from) => legalTargets(game, from).map(to => [from, to]));
      const captures = choices.filter(([, to]) => game.board[to]);
      const moves = captures.length && random() < 0.45 ? captures : choices;
      const [from, to] = moves[Math.floor(random() * moves.length)];
      game = playMove(game, from, to).game;
      if (ply % 13 === 0 || game.result) { compare(game); ++positions; }
    }
  }
  assert.ok(positions >= 25);
  console.log(`逐项比对 ${positions} 个随机局面`);
});

test('C++ 时间耗尽使用合法兜底，拒绝越界、无牌和残缺请求', () => {
  const p = positionForAI(createGame());
  for (const ms of [0, 1, 10, 30]) {
    const r = native(p, { timeMs: ms });
    assert.ok(legalTargets(p, r.best.from).includes(r.best.to));
    if (!ms) assert.equal(r.depth, 0);
    if (r.depth) assert.equal(r.candidates.length, 44);
  }
  const raw = nativeInput(p).trim();
  for (const value of ['bad', raw.slice(0, 30), raw + ' deal', raw.replace('JQ1 1000', 'JQ1 -5'),
    raw.replace(' -8 ', ' -30 '), ...[0, 17, 100, -2, 1.5].map(n => raw.replace(`1000 ${MAX_DEPTH} `, `1000 ${n} `)), nativeInput({ ...p, own: { ...p.own, rook: 0 } })]) {
    const invalid = invoke(value);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Invalid JQ1/);
  }
});

test('V2 固定深度对照，分支评分、首选、应手和版本一致', () => {
  const start = createGame(() => 0.999);
  const deep = compare(start, 3);
  assert.equal(deep.depth, 3);
  assert.equal(deep.fullDepth, 2);
  assert.ok(Object.values(deep.stats).every(n => n > 0));
  const pos = positionForAI(start);
  assert.deepEqual(native(pos, { timeMs: 3000, maxDepth: 3 }, false), deep.best);
  const game = playMove(playMove(start, 64, 1).game, 25, 88).game;
  compare(game, 3);
  for (const maxDepth of [0, 17, -1, NaN, Infinity, 1.5]) assert.throws(() => nativeInput(pos, { maxDepth }), RangeError);
});

test('V2 限时中断时的完整候选、概率和应手与固定深度重算一致', () => {
  const start = positionForAI(createGame());
  const timed = native(start, { timeMs: 1000 });
  assert.ok(timed.depth >= 3 && timed.depth <= MAX_DEPTH);
  const fixed = native(start, { maxDepth: timed.depth, timeMs: 10000 });
  assert.equal(fixed.depth, timed.depth);
  assert.deepEqual(timed.candidates, fixed.candidates);
  assert.deepEqual(timed.best, fixed.best);
  assert.equal(timed.score, fixed.score);
  assert.ok(timed.nodes >= fixed.nodes);
});

test('V2 互吃暗子后，对手的深层应手只按公开信息选择', () => {
  const game = playMove(playMove(createGame(() => 0.999), 64, 1).game, 25, 88).game;
  const changed = structuredClone(game);
  changed.moves[0].captured.kind = 'rook';
  const deep = g => native(positionForAI(g), { maxDepth: 4, timeMs: 5000 });
  const a = deep(game), b = deep(changed);
  assert.equal(a.depth, 4);
  assert.equal(b.depth, 4);
  assert.notEqual(a.score, b.score);
  let compared = 0;
  for (const c of a.candidates.filter(c => c.depth === 4)) {
    const match = b.candidates.find(d => d.from === c.from && d.to === c.to && d.depth === 4);
    if (!match) continue;
    assert.deepEqual(c.branches.map(o => o.reply), match.branches.map(o => o.reply));
    ++compared;
  }
  assert.ok(compared >= 4);
});

test('V2 在残局继续加深，保留全宽结果和三手杀，重复局面历史可跨递归帧', () => {
  const board = Array(SQUARES).fill(null);
  for (const [at, side, kind] of [[12, 'black', 'king'], [25, 'red', 'horse'], [51, 'red', 'rook'], [77, 'red', 'king']]) {
    board[at] = { side, kind, hidden: false };
  }
  const game = { ...createGame(), board, keys: [] };
  const mate = compare(game, 5);
  assert.deepEqual(mate.best, { from: 51, to: 49 });
  assert.equal(mate.score, 99997);
  const end = native(positionForAI(game), { maxDepth: 9, timeMs: 5000 });
  assert.equal(end.depth, 3, '已全宽证明三手杀，无需继续加深');
  assert.equal(end.fullDepth, 3);
  assert.ok(end.complete);
  assert.equal(end.score, mate.score);
  const board2 = Array(SQUARES).fill(null);
  for (const [at, side, kind] of [[86, 'red', 'king'], [14, 'red', 'rook'], [4, 'black', 'king']]) board2[at] = { side, kind, hidden: false };
  let state = { ...createGame(), board: board2, keys: [] };
  for (const [from, to] of [[14, 13], [4, 3], [13, 12], [3, 4], [12, 13], [4, 3]]) state = playMove(state, from, to).game;
  compare(state, 4);
  compare({ ...state, quietPlies: 117 }, 4);
});

test('随机全明固定深度两端逐项一致，1 秒报告可按相同深度重算', () => {
  let seed = 184715;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const start = createOpenGame(random);
  let game = start;
  for (let ply = 0; ply < 4; ++ply) {
    const report = compare(game, 3);
    assert.equal(report.depth, 3);
    assert.equal(report.fullDepth, 3);
    assert.equal(report.stats.chanceCuts, 0);
    assert.ok(report.complete && report.candidates.every(c => c.depth === report.depth && c.branches.length === 1 &&
      c.branches[0].probability === 1 && c.branches[0].revealed === null));
    game = playMove(game, report.best.from, report.best.to).game;
  }
  const position = positionForAI(start);
  const timed = native(position, { timeMs: 1000 });
  assert.ok(timed.complete && timed.depth >= 3 && timed.fullDepth === timed.depth);
  assert.equal(timed.stats.chanceCuts, 0);
  const fixed = native(position, { maxDepth: timed.depth, timeMs: 10000 });
  assert.deepEqual(timed.candidates, fixed.candidates);
  assert.deepEqual(timed.best, fixed.best);
});

test('C++ 与经过无剪枝 minimax 核验的三至五层全明评分和应手一致', () => {
  let checked = 0;
  for (const { game, depth } of minimaxCases()) {
    const report = compare(game, depth);
    assert.equal(report.fullDepth, depth);
    assert.equal(report.stats.chanceCuts, 0);
    checked += report.candidates.length;
  }
  assert.equal(checked, 191);
});

test('C++ 以独立裁判逐一验证 320 个三手胜局和 80 个无解对照', () => {
  let checked = 0;
  for (const { game, winning } of tactics()) {
    const report = native(positionForAI(game), { maxDepth: 3, timeMs: 10000 });
    const found = report.candidates.filter(c => c.score >= WIN - 3);
    const matches = m => winning.some(([from, to]) => from === m.from && to === m.to);
    assert.equal(found.length, winning.length);
    assert.ok(found.every(matches));
    assert.ok(winning.length ? matches(report.best) && report.score === WIN - 3 : report.score < WIN - 3);
    ++checked;
  }
  assert.equal(checked, 400);
});

test('实局马五进三，第七层不能为小概率翻车杀棋而丢掉明车，换色同样成立', () => {
  for (const taken of capturedKinds) {
    const game = rookUnderCannon(taken);
    for (const rotated of [false, true]) {
      const position = positionForAI(rotated ? swapColors(game) : game);
      const report = native(position, { timeMs: 12000, maxDepth: 7 });
      assert.equal(report.depth, 7);
      assertRookChoice(report, rotated);
    }
    assertRookChoice(native(positionForAI(game), { timeMs: 1000 }));
  }
});

test('随机全明旋转换色后，逐个合法首着的评分完全对称', () => {
  let seed = 297663;
  for (let i = 0; i < 8; ++i) {
    const g = createOpenGame(() => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32));
    const run = g => native(positionForAI(g), { timeMs: 10000, maxDepth: 3 });
    const a = run(g), b = run(swapColors(g));
    assert.equal(a.score, b.score);
    assert.equal(a.candidates.length, b.candidates.length);
    for (const c of a.candidates) {
      const other = b.candidates.find(d => d.from === 89 - c.from && d.to === 89 - c.to);
      assert.equal(other.score, c.score);
    }
  }
});
