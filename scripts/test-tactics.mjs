import assert from 'node:assert/strict';
import test from 'node:test';
import { chineseChessAI, forcedWinDistance, positionScore } from '../src/xiangqi/engine/chess-ai.js';
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js';

// With only one normal ply, the engine must resolve replies in quiescence.
const puzzles = [
  { name: '双车封线一步杀', pieces: [[3,9,5],[4,0,12],[0,1,1],[1,2,1]],
    winsImmediately: true },
  { name: '双马困毙单将', pieces: [[3,9,5],[4,0,12],[7,1,2],[0,1,2]],
    winsImmediately: true },
  { name: '唯一解将：帅向右避车', pieces: [[4,9,5],[3,0,12],[4,5,8]],
    expected: [4,9,5,9] },
  { name: '避开有车保护的马', pieces: [[3,9,5],[4,0,12],[0,8,1],[0,5,9],[1,5,8]],
    avoid: [0,8,0,5] },
  { name: '隔兵炮吃无根车', pieces: [[3,9,5],[4,0,12],[0,8,6],[0,6,7],[0,4,8]],
    expected: [0,8,0,4] },
];

function startingBoard() {
  const rank = [1,2,3,4,5,4,3,2,1];
  const board = Array.from({ length: 10 }, () => Array(9).fill(0));
  board[0] = rank.map(id => id + 7);
  board[9] = rank;
  for (const x of [1,7]) { board[2][x] = 13; board[7][x] = 6; }
  for (const x of [0,2,4,6,8]) { board[3][x] = 14; board[6][x] = 7; }
  return board;
}

for (const firstRed of [true, false]) {
  test('中炮对屏风马连续八步合法：' + (firstRed ? '红先' : '黑先'), () => {
    const board = startingBoard();
    for (let i = 0; i < 8; i++) {
      const red = i % 2 === 0 ? firstRed : !firstRed;
      const m = chineseChessAI(board, red, { timeLimit: 200 });
      assert.equal(m.finalindex, 0);
      assert.ok(canMove(board.slice().reverse(), 9-m.fy, m.fx, 9-m.ty, m.tx));
      board[m.ty][m.tx] = board[m.fy][m.fx];
      board[m.fy][m.fx] = 0;
    }
  });
}

test('屏风马先用车保炮，若黑方挺卒则红车吃炮', () => {
  const board = ['80abcba08','000000000','0d90009d0','e0e0e0e0e','000000000',
    '000000000','707070707','002060060','000000000','013454321']
    .map(row => Array.from(row, p => parseInt(p,16)));
  const options = { maxDepth: 4, timeLimit: 2000 };
  const best = (red) => {
    const m = chineseChessAI(board, red, options);
    return [m.fx,m.fy,m.tx,m.ty];
  };
  assert.deepEqual(best(false), [0,0,1,0]);
  assert.deepEqual(best(true), [1,9,1,2]);
  board[4][2] = board[3][2];
  board[3][2] = 0;
  assert.deepEqual(best(true), [1,9,1,2]);
});

test('无根车的评分随行棋方变化，左右镜像评分一致', () => {
  const board = Array.from({ length: 10 }, () => Array(9).fill(0));
  board[9][3] = 5; board[0][4] = 12;
  board[6][2] = 1; board[5][2] = 8;
  const before = structuredClone(board);
  assert.ok(positionScore(board, true) > 700);
  assert.ok(positionScore(board, false) < -700);
  assert.equal(positionScore(board, true), positionScore(board.map(row => row.slice().reverse()), true));
  assert.deepEqual(board, before);
});

for (const puzzle of puzzles) {
  for (const red of [true, false]) {
    test(puzzle.name + (red ? '（红）' : '（黑）'), () => {
      const board = Array.from({ length: 10 }, () => Array(9).fill(0));
      const row = y => red ? y : 9 - y;
      for (const [x, y, piece] of puzzle.pieces) {
        board[row(y)][x] = red ? piece : piece <= 7 ? piece + 7 : piece - 7;
      }
      const original = structuredClone(board);
      const best = chineseChessAI(board, red, { maxDepth: 1, timeLimit: 200 });
      assert.ok(best);
      assert.equal(best.depth, 1);
      assert.ok(canMove(board.slice().reverse(), 9-best.fy, best.fx, 9-best.ty, best.tx));
      const actual = [best.fx, row(best.fy), best.tx, row(best.ty)];
      if (puzzle.winsImmediately) {
        const after = board.map(rank => rank.slice()).reverse();
        after[9-best.ty][best.tx] = after[9-best.fy][best.fx];
        after[9-best.fy][best.fx] = 0;
        for (let y = 0; y < 10; y++) for (let x = 0; x < 9; x++) {
          const piece = after[y][x];
          if (!piece || (piece < 8) === red) continue;
          for (let ty = 0; ty < 10; ty++) for (let tx = 0; tx < 9; tx++) {
            assert.equal(canMove(after, y, x, ty, tx), false, '对手仍有合法应对');
          }
        }
      } else if (puzzle.expected) assert.deepEqual(actual, puzzle.expected);
      else assert.notDeepEqual(actual, puzzle.avoid);
      assert.deepEqual(board, original);
    });
  }
}

test('quiet horse move covers the palace exit and sets up a forced rook mate', () => {
  const board = [
    '00abc8000', '0000b0000', 'a000d0000', 'e02000000', '00e00000e',
    '000060010', '7000e0000', '000000000', '000040000', '000054300',
  ].map(row => Array.from(row, piece => parseInt(piece, 16)));
  const best = chineseChessAI(board, true, { book: false, maxDepth: 4, timeLimit: 4200 });
  assert.deepEqual([best.fx, best.fy, best.tx, best.ty], [2, 3, 1, 1]);
  assert.ok(best.score > 0 && forcedWinDistance(best.score) !== null);
});
