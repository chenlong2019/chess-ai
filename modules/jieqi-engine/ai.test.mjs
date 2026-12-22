import test from 'node:test';
import assert from 'node:assert/strict';
import { afterLegalMove, createGame, createPublicGame, endGame, legalTargets, playMove, saveGame, SQUARES } from './rules.ts';
import { analyze, DEFAULT_TIME_MS, positionForAI, think } from './ai/engine.ts';
import { distribution, kinds, material } from './ai/probability.ts';
import { MAX_DEPTH, MAX_EXTRA_PLIES } from './ai/limits.ts';
import { REVEAL_WIN, revealValue, WIN } from './ai/evaluation.ts';
import { assertRookChoice, capturedKinds, rookUnderCannon, swapColors } from './tests/rookSafety.mjs';
import * as v21 from './release/v2.1.0/jieqi.mjs';
import { canUndoTurn, defaultAI, playerMoves, restoreAIMatch, saveAIMatch, undoTurn } from './ai/match.ts';

const ordered = () => createGame(() => 0.999);
const full = { now: () => 0, maxDepth: 2 };
const one = { ...full, maxDepth: 1 };
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, `${x} ≠ ${y}`);
function advance(game, ...moves) {
  for (const [from, to] of moves) game = playMove(game, from, to).game;
  return game;
}
function position(red, black, turn = 'red') {
  const board = Array(SQUARES).fill(null);
  for (const [side, men] of [['red', red], ['black', black]]) {
    for (const [at, kind] of men) board[at] = { side, kind, hidden: false };
  }
  return { ...ordered(), board, keys: [], turn };
}
function candidate(analysis, from, to) {
  const item = analysis.candidates.find(move => move.from === from && move.to === to);
  assert.ok(item, `missing ${from} → ${to}`);
  return item;
}

test('首手按 15 张底牌无放回计算六种揭子概率，揭炮才将军，走法得分为加权均值', () => {
  const pos = positionForAI(createPublicGame());
  const { size, mean, outcomes } = distribution(pos.own);
  assert.equal(size, 15);
  assert.deepEqual(outcomes.map(o => o.probability), [2, 2, 2, 2, 2, 5].map(n => n / 15));
  for (const o of outcomes) near(mean * size, material[o.kind] + o.remainingMean * (size - 1));
  const report = analyze(pos, one);
  assert.equal(report.depth, 1);
  assert.equal(report.complete, true);
  assert.equal(report.candidates.length, 44);
  assert.equal(report.nodes, 259);
  const center = candidate(report, 58, 49);
  assert.deepEqual(center.branches.map(b => b.revealed), kinds);
  assert.deepEqual(center.branches.filter(b => b.check).map(b => b.revealed), ['cannon']);
  assert.ok(new Set(center.branches.map(b => b.score)).size >= 5);
  for (const c of report.candidates) {
    near(c.branches.reduce((total, b) => total + b.probability, 0), 1);
    near(c.branches.reduce((total, b) => total + b.probability * b.score, 0), c.score);
    if (c.from === 85) assert.deepEqual(c.branches.map(b => b.revealed), [null]);
  }
});

test('AI 不读取底牌、悔棋快照或对方暗吃身份，不同洗牌同一可见局面得分一致', () => {
  const initial = ordered(), before = saveGame(initial);
  const unknown = () => { throw new Error('read hidden information'); };
  Object.defineProperty(initial, 'deal', { get: unknown });
  const a = positionForAI(initial), b = positionForAI(createGame(() => 0));
  assert.deepEqual(a, b);
  assert.deepEqual(analyze(a, one), analyze(b, one));
  const game = advance(ordered(), [64, 1], [25, 88]);
  Object.defineProperty(game.moves[1].captured, 'kind', { get: unknown });
  for (const move of game.moves) Object.defineProperty(move, 'before', { get: unknown });
  const pos = positionForAI(game);
  assert.equal('deal' in pos, false);
  assert.equal(JSON.stringify(pos).includes('captured'), false);
  assert.equal(distribution(pos.own).size, 14);
  assert.equal(pos.own.horse, 2);
  assert.equal(pos.enemy.horse, 1);
  assert.equal(pos.enemyPublic.horse, 2);
  assert.equal(distribution(pos.enemy).size, 13);
  assert.equal(distribution(pos.enemyPublic).size, 14);
  const fresh = ordered();
  analyze(positionForAI(fresh), one);
  assert.equal(saveGame(fresh), before);
  const after = positionForAI(advance(ordered(), [64, 1], [0, 1]));
  assert.equal(after.own.cannon, 1); // 明子被吃后不能回到牌池
  assert.equal(after.enemy.horse, 1);
  assert.equal(after.enemy.rook, 1);
});

test('私有暗吃信息影响收益，但不能改变模拟对手的决策', () => {
  const game = advance(ordered(), [64, 1], [25, 88]);
  const a = analyze(positionForAI(game), full);
  const other = structuredClone(game);
  other.moves[0].captured.kind = 'rook';
  const b = analyze(positionForAI(other), full);
  assert.equal(a.depth, 2);
  assert.ok(a.complete && b.complete);
  let changed = 0;
  for (const c of a.candidates) {
    const d = candidate(b, c.from, c.to);
    assert.deepEqual(c.branches.map(x => x.reply), d.branches.map(x => x.reply));
    if (Math.abs(c.score - d.score) > 1e-7) changed++;
  }
  assert.ok(changed > 0);
});

test('白盒战术验证，双方必杀、唯一应将、终局无着可走', () => {
  const game = position([[85, 'king'], [49, 'pawn'], [10, 'rook'], [18, 'rook']], [[4, 'king']]);
  const mirrored = { ...game, turn: 'black', board: game.board.slice().reverse().map(p => p && ({ ...p, side: p.side === 'red' ? 'black' : 'red' })) };
  for (const g of [game, mirrored]) {
    const choice = analyze(positionForAI(g), full);
    near(choice.score, WIN - 1);
    const end = advance(g, [choice.best.from, choice.best.to]);
    assert.equal(end.result.winner, g.turn);
    assert.equal(analyze(positionForAI(end)).best, null);
  }
  const checked = position([[85, 'king']], [[3, 'king'], [4, 'rook']]);
  assert.deepEqual(analyze(positionForAI(checked), full).best, { from: 85, to: 86 });
  assert.equal(analyze(positionForAI(endGame(ordered(), 'agreement'))).best, null);
});

test('试走遵守 120 手、三次重复、单方长将，终局分数优先于子力', () => {
  const atLimit = { ...ordered(), quietPlies: 119 };
  assert.equal(candidate(analyze(positionForAI(atLimit), one), 54, 45).score, 0);
  const cycle = [[72, 81], [17, 8], [81, 72], [8, 17]];
  const repeat = advance(ordered(), [81, 72], [8, 17], ...cycle, ...cycle.slice(0, 3));
  near(candidate(analyze(positionForAI(repeat), one), 8, 17).score, 0);
  const checks = [[4, 3], [13, 12], [3, 4], [12, 13]];
  const checking = advance(position([[86, 'king'], [14, 'rook']], [[4, 'king']]), [14, 13], ...checks, ...checks.slice(0, 3));
  const losing = analyze(positionForAI(checking), full);
  near(candidate(losing, 12, 13).score, 1 - WIN);
  assert.notDeepEqual(losing.best, { from: 12, to: 13 });
});

test('默认 1000 毫秒，超时只返回完整覆盖所有候选的快照，极短预算仍走合法着', async () => {
  const pos = positionForAI(ordered());
  assert.equal(DEFAULT_TIME_MS, 1000);
  assert.throws(() => analyze(pos, { timeMs: NaN }), RangeError);
  assert.throws(() => analyze(pos, { timeMs: -1 }), RangeError);
  const immediate = analyze(pos, { timeMs: 0 });
  assert.equal(immediate.depth, 0);
  assert.ok(legalTargets(pos, immediate.best.from).includes(immediate.best.to));
  let clock = 0;
  const interrupted = analyze(pos, { now: () => clock++, timeMs: 80 });
  assert.equal(interrupted.depth, 1);
  assert.equal(interrupted.fullDepth, 1);
  assert.equal(interrupted.complete, false);
  assert.deepEqual(interrupted.candidates, analyze(pos, one).candidates);
  clock = 0;
  const report = analyze(pos, { now: () => clock++ });
  assert.equal(report.depth, 2);
  assert.equal(report.fullDepth, 1);
  assert.equal(report.complete, false);
  assert.equal(report.candidates.length, 44);
  assert.ok(report.elapsedMs <= DEFAULT_TIME_MS);
  assert.ok(report.candidates.every(c => c.branches.every(b => !!b.reply)));
  const control = new AbortController();
  const work = think(pos, { signal: control.signal });
  control.abort();
  assert.equal(await work, null);
  assert.equal(await think(pos, { signal: control.signal }), null);
  const immediateCancel = new AbortController();
  assert.equal(await think(pos, {
    timeMs: 0, signal: immediateCancel.signal, now: () => { immediateCancel.abort(); return 0; },
  }), null, '最后一个时间片收到取消时也不能交付走法');
  const asyncResult = await think(pos, one);
  assert.deepEqual(asyncResult, analyze(pos, one));
});

test('人机悔棋按玩家轮次回退，执黑不撤销 AI 首着，保存和恢复不改变底牌', () => {
  const start = ordered();
  const first = advance(start, [64, 1]);
  const pair = advance(first, [25, 88]);
  const next = advance(pair, [54, 45]);
  assert.equal(canUndoTurn(first, 'black'), false);
  assert.equal(undoTurn(first, 'black'), first);
  assert.deepEqual(undoTurn(first, 'red'), start);
  assert.deepEqual(undoTurn(pair, 'red'), start);
  assert.deepEqual(undoTurn(pair, 'black'), first);
  assert.deepEqual(undoTurn(next, 'black'), first);
  assert.deepEqual(undoTurn(next, 'red'), pair);
  assert.equal(undoTurn(next, 'black').deal, start.deal);
  for (const ai of [defaultAI, { side: 'black', timeMs: 200 }]) {
    assert.deepEqual(restoreAIMatch(saveAIMatch(next, ai)), { game: next, ai });
    assert.deepEqual(restoreAIMatch(saveAIMatch(start, ai)), { game: start, ai });
    assert.equal(restoreAIMatch(saveAIMatch(endGame(next, 'resign'), ai)), null);
  }
  for (const raw of ['{', '{}', saveAIMatch(start, { side: 'x', timeMs: 500 }), saveAIMatch(start, { side: 'red', timeMs: -1 })]) {
    assert.throws(() => restoreAIMatch(raw));
  }
});

test('人机着法和吃子只亮出自己吃的暗子，终局揭示两方身份，原局不变', () => {
  const game = advance(ordered(), [64, 1], [25, 88]);
  const captures = (game, side) => playerMoves(game, side).map(m => m.captured.kind);
  assert.deepEqual(captures(game, 'red'), ['horse', 'hidden']);
  assert.deepEqual(captures(game, 'black'), ['hidden', 'horse']);
  assert.deepEqual(captures(endGame(game, 'agreement'), 'black'), ['horse', 'horse']);
  assert.deepEqual(game.moves.map(m => m.captured.kind), ['horse', 'horse']);
});

test('V2 深搜找出三手杀，两种应将均可由实际裁判验证', () => {
  const game = position([[77, 'king'], [25, 'horse'], [51, 'rook']], [[12, 'king']]);
  const input = positionForAI(game);
  const short = analyze(input, full);
  const deeper = analyze(input, { maxDepth: 3, now: () => 0 });
  // 新评估在第二层就偏好封住中路，但此时尚不能报杀。
  assert.deepEqual(v21.analyze(input, full).best, { from: 25, to: 32 });
  assert.deepEqual(short.best, { from: 51, to: 49 });
  assert.ok(short.score < WIN - 3);
  assert.equal(deeper.version, 2);
  assert.equal(deeper.fullDepth, 3);
  assert.equal(deeper.complete, true);
  assert.equal(deeper.depth, 3);
  assert.equal(deeper.score, WIN - 3);
  assert.deepEqual(deeper.best, { from: 51, to: 49 });
  const checked = advance(game, [51, 49]);
  assert.deepEqual(legalTargets(checked, 12), [3, 21]);
  for (const to of [3, 21]) {
    const end = advance(checked, [12, to], [49, 13]);
    assert.equal(end.result.winner, 'red');
  }
});

test('全明深搜中途超时只发布上一个完整轮次，搜索可中途取消', async () => {
  // 选用没有三手杀的局面，避免完整证明胜负后提前结束。
  const p = positionForAI(position([[77, 'king'], [63, 'horse']], [[12, 'king'], [35, 'horse']]));
  let ticks = 0;
  const last = analyze(p, { maxDepth: 3, now: () => ticks++ });
  const cutoff = ticks + 5;
  ticks = 0;
  const interrupted = analyze(p, { maxDepth: 8, timeMs: cutoff + 8, now: () => ticks++ });
  assert.ok(interrupted.nodes > last.nodes);
  assert.equal(interrupted.depth, 3);
  assert.deepEqual(interrupted.candidates, last.candidates);
  assert.deepEqual(interrupted.best, last.best);
  assert.equal(interrupted.score, last.score);
  const controller = new AbortController();
  const work = think(p, { signal: controller.signal, maxDepth: 16, now: () => {
    if (++ticks === cutoff + 100) controller.abort();
    return 0;
  } });
  assert.equal(await work, null);
});

test('V2 不依赖真实底牌，所有候选保留该轮完整概率和独立深度', () => {
  const game = ordered();
  Object.defineProperty(game, 'deal', { get() { throw Error('unexpected deal access'); } });
  const p = positionForAI(game);
  const before = structuredClone(p);
  const deep = analyze(p, { maxDepth: 3, now: () => 0 });
  assert.deepEqual(p, before);
  assert.equal(deep.candidates.length, 44);
  assert.equal(deep.candidates.filter(c => c.depth === 3).length, 6);
  assert.ok(deep.stats.cutoffs > 0 && deep.stats.chanceCuts > 0 && deep.stats.ttHits > 0 && deep.stats.tacticalNodes > 0);
  assert.equal(candidate(deep, deep.best.from, deep.best.to).depth, 3);
  for (const c of deep.candidates) {
    assert.ok(c.depth === 2 || c.depth === 3);
    assert.equal(c.branches.length, p.board[c.from].hidden ? 6 : 1);
    near(c.branches.reduce((sum, b) => sum + b.probability, 0), 1);
    near(c.score, c.branches.reduce((sum, b) => sum + b.probability * b.score, 0));
    if (c.depth === 3) assert.ok(c.score <= deep.score + 1e-7);
  }
  for (const maxDepth of [-1, 0, 1.2, 17, 1e6, Infinity, NaN, '2']) {
    assert.throws(() => analyze(p, { maxDepth }), RangeError);
  }
});

test('有暗子时小概率胜负不会掩盖确定的子力损失，真正的一步胜仍优先', () => {
  assert.equal(revealValue(2 * material.rook), 2 * material.rook);
  assert.equal(revealValue(WIN - 1), REVEAL_WIN - 1);
  assert.ok(revealValue(WIN - 7) / 6 < material.rook - material.pawn);
  const scale = [0, 100, 900, 1800, 1801, 3000, 6000, WIN - MAX_DEPTH - MAX_EXTRA_PLIES, WIN - 3, WIN - 1];
  for (const [i, score] of scale.entries()) {
    if (i) assert.ok(revealValue(score) > revealValue(scale[i - 1]));
    assert.ok(revealValue(-score) === -revealValue(score));
  }
  const g = position([[85, 'king'], [49, 'pawn'], [10, 'rook'], [18, 'rook']], [[4, 'king']]);
  g.board[89] = ordered().board[89];
  const result = analyze(positionForAI(g), { maxDepth: 7, now: () => 0 });
  assert.equal(result.score, REVEAL_WIN - 1);
  assert.equal(result.depth, 2);
  assert.equal(advance(g, [result.best.from, result.best.to]).result.winner, 'red');
});

test('马五进三后红炮已有炮架，黑车吃兵会丢车，吃马可以拆掉炮架', () => {
  for (const taken of capturedKinds) {
    const game = rookUnderCannon(taken);
    const { own, enemy, enemyPublic } = positionForAI(game);
    assert.equal(distribution(own).size, 6);
    assert.equal(own.rook, 1);
    assert.equal(distribution(enemy).size, 2);
    assert.equal(distribution(enemyPublic).size, 3);
    assert.ok(legalTargets(game, 49).includes(47));
    assert.ok(legalTargets(game, 49).includes(31));
    assert.ok(legalTargets(game, 49).includes(51));
    const greedy = afterLegalMove(game, 49, 47, null);
    assert.ok(legalTargets(greedy, 53).includes(47));
    assert.ok(!legalTargets(afterLegalMove(game, 49, 51, null), 53).includes(51));
    assertRookChoice(analyze(positionForAI(game), full));
    assertRookChoice(analyze(positionForAI(swapColors(game)), full), true);
  }
});

test('隔马吃车后碰巧翻车，回炮挡车可以化解原选搜误判的一步杀', () => {
  let game = rookUnderCannon('cannon');
  function move(g, from, to, kind = null) {
    assert.ok(legalTargets(g, from).includes(to));
    const child = afterLegalMove(g, from, to, kind);
    return { ...child, moves: child.keys.length === 1 ? [] : [...g.moves, { side: g.turn, check: child.check }] };
  }
  for (const m of [[49, 47], [53, 47], [29, 38, 'rook'], [47, 49], [5, 13, 'pawn']]) game = move(game, ...m);
  assert.equal(move(move(game, 51, 44), 38, 83).result?.reason, 'mate');
  const defend = move(game, 49, 47);
  assert.ok(!legalTargets(defend, 38).includes(83));
  for (const [from, p] of defend.board.entries()) {
    if (p?.side !== 'black' || p.hidden) continue;
    for (const to of legalTargets(defend, from)) assert.notEqual(move(defend, from, to).result?.winner, 'black');
  }
});

test('TypeScript 第七层复查实局，宁可吃马保车也不赌下一次翻车', () => {
  const report = analyze(positionForAI(rookUnderCannon('cannon')), { maxDepth: 7, now: () => 0 });
  assert.equal(report.depth, 7);
  assertRookChoice(report);
  assert.ok(candidate(report, 49, 47).score < 2 * material.pawn);
});
