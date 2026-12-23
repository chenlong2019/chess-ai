import assert from 'node:assert/strict';
import test from 'node:test';
import { iccs, inCheck, legal, play, readGame } from '../modules/xiangqi-commentary/position.ts';
import { explainGame } from '../modules/xiangqi-commentary/index.ts';
import { canMove, isCheck } from '../src/xiangqi/engine/ChessPieceRule.js';
import { INITIAL_RED_BOTTOM_BOARD, MATE_SCORE } from '../src/xiangqi/engine/chess-ai.js';
import { commentaryInput, liveCommentary } from '../src/xiangqi/liveCommentary.ts';

const grid = cells => Array.from({length:10}, (_, i) => cells.slice(i * 9, i * 9 + 9));
const point = square => ({row:Math.floor(square / 9), col:square % 9});
function positionAfter(moves, computer = []) {
  let position = readGame({}).current;
  const history = [];
  for (const code of moves) {
    const {before, after, from, to} = play(position, code);
    history.push({before:grid(before.cells), turn:before.turn, computer:computer.includes(history.length),
      move:{from:point(from), to:point(to)}});
    position = after;
  }
  return {board:grid(position.cells), turn:position.turn, history, id:'example'};
}

test('app snapshots provide only the last two plies and keep the preceding human explanation', () => {
  const live = positionAfter(['h2e2','h9g7','h0g2','i9h9'], [1,3]);
  assert.deepEqual(commentaryInput(live).moves, ['h0g2','i9h9']);
  assert.deepEqual(readGame(commentaryInput(live)).current.cells, live.board.flat());
  const commentary = liveCommentary(live);
  assert.match(commentary.previous, /红方马二进三/);
  assert.match(commentary.summary, /黑方车9平8/);
  assert.equal(liveCommentary(positionAfter(['h2e2','h9g7'])).previous, undefined);
  assert.equal(liveCommentary(live, 'black-resigned').previous, undefined);
  assert.deepEqual(commentaryInput({...live, turn:'black'}).moves, []);
});

test('convert the score pool result to ICCS, changing score perspective exactly once', () => {
  const live = positionAfter(['h2h9']);
  const best = {fx:8, fy:0, tx:7, ty:0, score:145, depth:19};
  const reply = {fx:7, fy:9, tx:6, ty:7, score:-144, depth:18};
  const info = liveCommentary(live, undefined, best, reply);
  assert.equal(info.evaluation, '黑方稍优');
  assert.match(info.variation, /黑方可走车9平8.*红方可接马二进三/);
  assert.equal(liveCommentary(live, undefined, {...best, score:5-MATE_SCORE}).evaluation, '红方有杀棋机会');
  assert.equal(liveCommentary(live, 'draw', best).variation, undefined);
  assert.equal(liveCommentary(live, undefined, {...best, fx:7}).variation, undefined);
});

test('bad legacy history falls back to the diagram and malformed positions cannot stop play', () => {
  const live = positionAfter(['h2e2','h9g7']);
  live.history[0].before[0][4] = 0;
  assert.deepEqual(liveCommentary(live).text, explainGame({board:live.board, turn:live.turn}).text);
  live.board[0][4] = 0;
  assert.equal(liveCommentary(live).invalid, true);
  assert.equal(liveCommentary(live).variation, undefined);
});

test('the standalone rules match the board for every source and target over seeded games', () => {
  let seed = 181912, positions = 0;
  const random = n => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) % n);
  for (let game = 0; game < 4; game++) {
    let current = readGame({}).current;
    assert.deepEqual(grid(current.cells), INITIAL_RED_BOTTOM_BOARD);
    for (let ply = 0; ply < 64; ply++) {
      ++positions;
      const rules = grid(current.cells).reverse();
      const red = current.turn === 'red';
      assert.equal(inCheck(current.cells, current.turn), isCheck(rules, red));
      const choices = [];
      for (let from = 0; from < 90; from++) {
        const p = current.cells[from];
        if (!p || (p < 8) !== red) continue;
        for (let to = 0; to < 90; to++) {
          const expected = canMove(rules, 9 - Math.floor(from / 9), from % 9, 9 - Math.floor(to / 9), to % 9);
          assert.equal(legal(current, from, to), expected, `game ${game}, ply ${ply}, ${iccs(from, to)}`);
          if (expected) choices.push(iccs(from, to));
        }
      }
      if (!choices.length) break;
      const code = choices[random(choices.length)];
      const text = explainGame({board:grid(current.cells), turn:current.turn, moves:[code]}).text;
      assert.doesNotMatch(text, /undefined|NaN|\[object/);
      current = play(current, code).after;
    }
  }
  assert.ok(positions >= 160);
});
