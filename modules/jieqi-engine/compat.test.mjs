import assert from 'node:assert/strict';
import test from 'node:test';
import * as v1 from './release/v1.0.0/jieqi.mjs';
import { analyze, positionForAI } from './ai/engine.ts';
import { nativeInput } from './ai/native.ts';
import { createGame, inCheck, legalTargets, playMove, restoreGame, saveGame } from './rules.ts';

test('V2 几何加速与归档 V1 裁判逐手一致，支持原棋谱和只吃子生成', () => {
  let seed = 184715;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  let positions = 0;
  for (let pair = 0; pair < 12; pair++) {
    let game = createGame(random);
    let old = v1.restoreGame(saveGame(game));
    while (!game.result && game.moves.length < 100) {
      ++positions;
      const moves = [];
      for (let from = 0; from < game.board.length; ++from) {
        if (game.board[from]?.side !== game.turn) continue;
        const targets = v1.legalTargets(old, from);
        assert.deepEqual(legalTargets(game, from), targets);
        assert.deepEqual(legalTargets(game, from, true), targets.filter(to => old.board[to]));
        for (const to of targets) moves.push([from, to]);
      }
      const captures = moves.filter(([, to]) => game.board[to]);
      const choices = captures.length && random() < .5 ? captures : moves;
      const move = choices[Math.floor(random() * choices.length)];
      old = v1.playMove(old, ...move).game;
      game = playMove(game, ...move).game;
      assert.deepEqual(game.board, old.board);
      assert.deepEqual(game.keys, old.keys);
      assert.equal(game.quietPlies, old.quietPlies);
      assert.equal(game.check, old.check);
      for (const side of ['red', 'black']) assert.equal(inCheck(game.board, side), v1.inCheck(old.board, side));
      assert.deepEqual(game.result, old.result);
    }
    const saved = v1.saveGame(old);
    assert.equal(saveGame(restoreGame(saved)), saved);
  }
  assert.ok(positions > 600);
  console.log(`与 V1 裁判核对 ${positions} 个局面`);
});

test('正常揭棋的常规开局两层评分和应手与 V1 一致，兼容旧版 JQ1 请求', () => {
  let game = createGame(() => .999);
  const options = { maxDepth: 2, now: () => 0 };
  for (const move of [null, [64, 1], [25, 88]]) {
    if (move) game = playMove(game, ...move).game;
    assert.equal(nativeInput(positionForAI(game), options), v1.nativeInput(v1.positionForAI(game)));
    const old = v1.analyze(v1.positionForAI(game), options);
    const current = analyze(positionForAI(game), options);
    assert.equal(current.fullDepth, 2);
    assert.deepEqual(current.best, old.best);
    assert.equal(current.score, old.score);
    assert.equal(current.nodes, old.nodes);
    assert.deepEqual(current.candidates.map(({ from, to, branches, score }) => ({ from, to, branches, score })), old.candidates);
  }
});
