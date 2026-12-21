import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createGame, createPublicGame, playMove, publicReveals, replayPublicMove, reviewGame } from './rules.ts';

const loader = registerHooks({ resolve(specifier, context, next) {
  return next(specifier === './rules' ? './rules.ts' : specifier, context);
} });
const { playReviewMove, positionAt, reviewLines, saveBranches } = await import('./review.ts').finally(() => loader.deregister());

function fixture() {
  let actual = createGame(() => 0.999);
  let publicGame = createPublicGame();
  for (const [from, to] of [[64, 1], [25, 88], [54, 45], [27, 36]]) {
    const next = playMove(actual, from, to);
    actual = next.game;
    publicGame = replayPublicMove(publicGame, from, to, publicReveals(next.move));
  }
  return { actual, publicGame };
}

test('复盘按原底牌还原双方暗吃，旧档仅补未出现的棋种，重开后结果一致', () => {
  const { actual, publicGame } = fixture();
  const main = reviewGame(publicGame, actual.deal);
  assert.deepEqual(main, actual);
  assert.equal(main.moves[0].captured.kind, 'horse');
  assert.equal(main.moves[1].captured.kind, 'horse');
  const old = reviewGame(publicGame);
  assert.deepEqual(old, reviewGame(publicGame));
  for (const i of [0, 15]) assert.deepEqual(old.deal.slice(i, i + 15).sort(), actual.deal.slice(i, i + 15).sort());
  for (const game of [main, old]) {
    for (const [i, move] of game.moves.entries()) {
      const before = positionAt(game, i);
      assert.equal(before.turn, move.side);
      assert.deepEqual(playMove(before, move.from, move.to).game, positionAt(game, i + 1));
    }
  }
  assert.throws(() => reviewGame(publicGame, []), /底牌/);
  const wrong = actual.deal.slice();
  [wrong[1], wrong[0]] = [wrong[0], wrong[1]];
  assert.throws(() => reviewGame(publicGame, wrong), /底牌/);
  assert.throws(() => reviewGame(publicGame, Array(30).fill('rook')), /底牌/);
});

test('复盘可改走、续走、退回另开分支，重走已有着法不重复建线，原谱始终不变', () => {
  const { actual } = fixture();
  const saved = structuredClone(actual);
  const lines = reviewLines(actual);
  assert.equal(playReviewMove(lines, 0, 0, 64, 19), null);
  assert.equal(playReviewMove(lines, 0, 0, 64, 1).lines, lines);
  const a = playReviewMove(lines, 0, 1, 0, 1);
  assert.equal(a.line, 1);
  assert.equal(a.lines[1].game.moves[1].captured.kind, 'cannon');
  const b = playReviewMove(a.lines, 1, 2, 54, 45);
  assert.equal(b.line, 1);
  assert.equal(b.lines[1].game.moves.length, 3);
  const c = playReviewMove(b.lines, 1, 2, 56, 47);
  assert.equal(c.line, 2);
  assert.equal(c.lines[2].parent, 1);
  const d = playReviewMove(c.lines, 2, 1, 27, 36);
  assert.equal(d.lines[3].parent, 0);
  assert.equal(playReviewMove(d.lines, 3, 1, 25, 88).line, 0);
  assert.equal(playReviewMove(d.lines, 0, 1, 0, 1).line, 1);
  const e = playReviewMove(d.lines, 0, 4, 56, 47);
  assert.equal(e.line, 4);
  assert.equal(e.lines[4].start, 4);
  const branches = saveBranches(e.lines);
  const restored = reviewLines(actual, JSON.parse(JSON.stringify(branches)));
  assert.deepEqual(restored, e.lines);
  assert.equal(playReviewMove(restored, 1, 2, 56, 47).line, 2);
  assert.deepEqual(actual, saved);
  assert.throws(() => reviewLines(actual, [{ parent: 4, start: 1, moves: [[0, 1]] }]), /起点/);
  assert.throws(() => reviewLines(actual, [{ parent: 0, start: 1, moves: [[0, 89]] }]), /走法/);
  assert.throws(() => positionAt(actual, -1), /手数/);
});

test('规则判定的终局不能继续，退一步可另走，并保留该步之前的局面历史', () => {
  let game = createGame(() => 0.999);
  for (const [from, to] of [[85, 76], [4, 13], [76, 85], [13, 4], [85, 76], [4, 13], [76, 85], [13, 4]]) {
    game = playMove(game, from, to).game;
  }
  assert.equal(game.result.reason, 'repetition');
  const lines = reviewLines(game);
  assert.equal(playReviewMove(lines, 0, 8, 54, 45), null);
  const other = playReviewMove(lines, 0, 7, 27, 36);
  assert.equal(other.lines[1].game.result, null);
  assert.equal(other.lines[1].game.moves.at(-1).revealed, 'pawn');
  assert.deepEqual(positionAt(other.lines[1].game, 7), positionAt(game, 7));
});
