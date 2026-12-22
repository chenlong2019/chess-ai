import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createGame, createOpenGame, createPublicGame, inCheck, initialRoles, legalTargets,
  playMove, restoreGame, saveGame, SQUARES, undoMove,
} from './rules.ts';
import { analyze, positionForAI } from './ai/engine.ts';
import { canUndoTurn, createAIGame, defaultAI, playerMoves, restoreAIMatch, saveAIMatch, undoTurn } from './ai/match.ts';
import { nativeInput } from './ai/native.ts';
import { distribution } from './ai/probability.ts';

const settings = { ...defaultAI, open: true };
function randomFor(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
function moves(game) {
  return game.board.flatMap((_, from) => legalTargets(game, from).map(to => [from, to]));
}
function assertOpen(game) {
  assert.equal(game.open, true);
  assert.equal(game.board.some(p => p?.hidden), false);
  assert.ok(game.moves.every(m => m.revealed === null && !m.captured?.wasHidden));
  const p = positionForAI(game);
  assert.equal('deal' in p, false);
  assert.equal('open' in p, false);
  assert.ok(p.keys.every(key => !/[xX]/.test(key)));
  for (const bag of [p.own, p.enemy, p.enemyPublic]) {
    assert.deepEqual(distribution(bag), { size: 0, mean: 0, outcomes: [] });
  }
  const fields = nativeInput(p).trim().split(' ');
  assert.ok(fields.slice(6, 96).every(code => Math.abs(Number(code)) <= 7));
  assert.ok(fields.slice(96, 114).every(count => count === '0'));
}

test('随机全明保留双方牌组和将帅位置，起手无将军且双方有合法着法', () => {
  const keys = new Set();
  const random = randomFor(90221);
  for (let i = 0; i < 512; i++) {
    const game = createAIGame(settings, random);
    assertOpen(game);
    assert.equal(game.keys.length, 1);
    keys.add(game.keys[0]);
    assert.equal(game.moves.length, 0);
    assert.equal(game.result, null);
    assert.equal(game.turn, 'red');
    assert.equal(game.board.filter(Boolean).length, 32);
    for (const [side, king] of [['red', 85], ['black', 4]]) {
      assert.deepEqual(game.board[king], { side, hidden: false, kind: 'king' });
      const hand = game.board.filter(p => p?.side === side && p.kind !== 'king').map(p => p.kind);
      assert.deepEqual(hand.sort(), [...initialRoles].sort());
      assert.equal(inCheck(game.board, side), false);
      assert.ok(moves({ ...game, turn: side }).length);
    }
    assert.deepEqual(restoreGame(saveGame(game)), game);
  }
  assert.equal(keys.size, 512);
  for (const constant of [0, .2, .65, .7, .999]) assertOpen(createOpenGame(() => constant));
  assert.deepEqual(createAIGame(defaultAI, randomFor(5)), createGame(randomFor(5)));
  assert.equal(createPublicGame().board.filter(p => p?.hidden).length, 30);
});

test('开局即按明子规则，原位棋种不限制走法，存档拒绝不合法的开局', () => {
  const start = createOpenGame(() => .999);
  const raw = JSON.parse(saveGame(start));
  // 炮位换成仕，兵位换成相。第一手即可出宫或过河。
  [raw.deal[23], raw.deal[18]] = [raw.deal[18], raw.deal[23]];
  [raw.deal[26], raw.deal[17]] = [raw.deal[17], raw.deal[26]];
  const game = restoreGame(JSON.stringify(raw));
  assertOpen(game);
  assert.equal(game.board[64].kind, 'advisor');
  assert.equal(game.board[56].kind, 'elephant');
  assert.deepEqual(legalTargets(game, 64), [72, 74]);
  assert.equal(playMove(game, 64, 1), null);
  assert.ok(legalTargets(game, 56).includes(36));
  assert.equal(playMove(game, 56, 36).move.revealed, null);
  assert.equal(playMove(game, 56, 47), null);
  const blocked = game.board.slice();
  blocked[46] = blocked[54]; blocked[54] = null;
  assert.equal(legalTargets({ ...game, board: blocked }, 56).includes(36), false);
  for (const side of [0, 15]) {
    const broken = JSON.parse(saveGame(start));
    [broken.deal[side + 8], broken.deal[side + 12]] = [broken.deal[side + 12], broken.deal[side + 8]];
    assert.equal(restoreGame(JSON.stringify(broken)), null, '中炮不能让一方开局被将');
  }
  for (const bad of [{ open: false }, { open: 'true' }, { deal: [] }, { moves: [[64, 1]] }]) {
    assert.equal(restoreGame(JSON.stringify({ ...raw, ...bad })), null);
  }
});

test('实战随机全明避免红黑任一方一步胜，原始测试题和旧存档仍可重现', () => {
  const random = randomFor(727008);
  const mate = createOpenGame(random);
  assert.equal(playMove(mate, 58, 31).game.result.reason, 'mate');
  assert.deepEqual(restoreAIMatch(saveAIMatch(mate, settings)).game, mate);
  assert.deepEqual(createAIGame(settings, randomFor(727008)), createOpenGame(random));
  const numbers = [];
  const source = randomFor(727008);
  createOpenGame(() => { const value = source(); numbers.push(value); return value; });
  let n = 0;
  const fallback = createAIGame(settings, () => numbers[n++ % numbers.length]);
  assert.ok(n <= 16 * numbers.length);
  for (const g of [fallback, ...Array.from({ length: 32 }, () => createAIGame(settings, random))]) {
    for (const turn of ['red', 'black']) {
      const start = { ...g, turn };
      assert.ok(moves(start).every(m => !playMove(start, ...m).game.result));
    }
  }
});

test('全明开局即记入重复历史，吃子、悔棋、续局不回到暗子布局', () => {
  const start = createOpenGame(() => .999);
  let game = start;
  const cycle = [[81, 72], [8, 17], [72, 81], [17, 8]];
  for (const [from, to] of [...cycle, ...cycle]) game = playMove(game, from, to).game;
  assert.deepEqual(game.result, { winner: null, reason: 'repetition' });
  assert.deepEqual(restoreGame(saveGame(game)), game);
  assert.equal(restoreAIMatch(saveAIMatch(game, settings)), null);
  const first = playMove(start, 64, 1).game;
  const second = playMove(first, 25, 88).game;
  assertOpen(second);
  for (const side of ['black', 'red']) {
    assert.deepEqual(playerMoves(second, side).map(m => m.captured.kind), ['horse', 'horse']);
    const ai = { ...settings, side };
    const restored = restoreAIMatch(saveAIMatch(second, ai));
    assert.deepEqual(restored, { game: second, ai });
    assert.deepEqual(undoTurn(restored.game, side), side === 'red' ? start : first);
    assert.ok(!canUndoTurn(undoTurn(restored.game, side), side));
  }
  assert.deepEqual(undoMove(first), start);
  assert.equal('open' in JSON.parse(saveGame(createGame())), false);
  assert.deepEqual(restoreAIMatch(saveAIMatch(start, settings)), { game: start, ai: settings });
});

test('随机全明实战裁判与 AI 一致，所有候选只有一个确定结果，无揭子或暗吃', () => {
  const random = randomFor(80146);
  let g = createOpenGame(random);
  for (let ply = 0; ply < 80 && !g.result; ply++) {
    assertOpen(g);
    const legal = moves(g);
    const report = analyze(positionForAI(g), { maxDepth: ply % 5 ? 1 : 2, now: () => 0 });
    assert.equal(report.candidates.length, legal.length);
    assert.equal(report.stats.chanceCuts, 0);
    for (const c of report.candidates) {
      const child = playMove(g, c.from, c.to).game;
      assert.equal(c.branches.length, 1);
      const [b] = c.branches;
      assert.deepEqual([b.probability, b.revealed, b.score, b.check], [1, null, c.score, child.check]);
      if (b.reply) assert.ok(playMove(child, b.reply.from, b.reply.to));
    }
    const move = legal[Math.floor(random() * legal.length)];
    g = playMove(g, ...move).game;
  }
  assert.ok(g.moves.length > 10 && g.moves.some(m => m.captured));
  assert.equal(g.board.length, SQUARES);
  assert.deepEqual(restoreGame(saveGame(g)), g);
});
