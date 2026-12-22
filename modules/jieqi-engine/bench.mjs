// npm run jieqi:bench -- [牌局数量] [每步毫秒] [种子]
import assert from 'node:assert/strict';
import { createGame, legalTargets, playMove, restoreGame, saveGame } from './rules.ts';
import { analyze, DEFAULT_TIME_MS, positionForAI } from './ai/engine.ts';
import { material } from './ai/probability.ts';

const [pairs = 1, timeMs = DEFAULT_TIME_MS, seed = 20261222] = process.argv.slice(2).map(Number);
if (![pairs, timeMs, seed].every(Number.isSafeInteger) || pairs < 1 || timeMs < 1) throw new Error('参数需要整数，局数和时间必须大于 0');
function prng(state) {
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
// 原房间的优先吃子策略，同分随机。复现时固定洗牌和对手的伪随机数种子。
function baseline(position, random) {
  let best = -1;
  const moves = [];
  position.board.forEach((piece, from) => {
    if (piece?.side !== position.turn) return;
    for (const to of legalTargets(position, from)) {
      const target = position.board[to];
      const score = target ? target.hidden ? 300 : material[target.kind] : piece.hidden ? 50 : 0;
      if (score > best) { moves.length = 0; best = score; }
      if (score === best) moves.push({ from, to });
    }
  });
  return moves[Math.floor(random() * moves.length)];
}
const summary = { pairs, timeMs, seed, wins: 0, draws: 0, losses: 0, unfinished: 0, depths: {}, complete: 0 };
const times = [];
for (let i = 0; i < pairs; i++) {
  const start = createGame(prng(seed + i));
  for (const side of ['red', 'black']) {
    const random = prng(seed + i + 1000);
    let game = start;
    while (!game.result && game.moves.length < 400) {
      const position = positionForAI(game);
      let move;
      if (position.turn === side) {
        const report = analyze(position, { timeMs });
        move = report.best;
        summary.depths[report.depth] = (summary.depths[report.depth] ?? 0) + 1;
        if (report.complete) summary.complete++;
        times.push(report.elapsedMs);
      } else move = baseline(position, random);
      assert.ok(move);
      const next = playMove(game, move.from, move.to);
      assert.ok(next, `非法着法 ${JSON.stringify(move)}`);
      game = next.game;
    }
    assert.equal(saveGame(restoreGame(saveGame(game))), saveGame(game));
    const result = !game.result ? 'unfinished' : !game.result.winner ? 'draws' : game.result.winner === side ? 'wins' : 'losses';
    summary[result]++;
    console.log(JSON.stringify({ seed: seed + i, side, plies: game.moves.length, result, reason: game.result?.reason }));
  }
}
times.sort((a, b) => a - b);
console.log(JSON.stringify({ ...summary, moves: times.length, medianMs: Math.round(times[times.length >> 1]), maxMs: Math.round(times.at(-1)) }));
