import assert from 'node:assert/strict';
import { opposite, restoreGame, SQUARES } from '../rules.ts';

// 用合法的 43 手复原截图，不假定这就是实战的历史。最后一着马五进三
// 吃明炮，重置可逆历史。被黑方暗吃的红子在截图不可见，共三种可能。
export const capturedKinds = ['cannon', 'elephant', 'pawn'];
const moves = [
  [60, 51], [33, 42], [51, 42], [31, 40], [42, 51], [40, 49], [51, 52], [49, 58],
  [84, 76], [58, 49], [54, 45], [3, 13], [82, 63], [19, 37], [63, 46], [49, 46],
  [76, 66], [46, 52], [66, 74], [37, 57], [74, 82], [57, 77], [86, 76], [52, 49],
  [70, 52], [13, 22], [52, 53], [1, 20], [81, 54], [6, 26], [83, 67], [7, 24],
  [87, 71], [24, 32], [88, 69], [32, 42], [56, 47], [35, 44], [64, 65], [25, 52],
  [65, 58], [52, 51], [58, 51],
];
export function rookUnderCannon(taken) {
  assert.ok(capturedKinds.includes(taken));
  const [rightBack, rightWing] = capturedKinds.filter(kind => kind !== taken);
  const deal = [
    'horse', 'advisor', 'horse', 'pawn', 'rook', 'pawn', 'advisor', 'cannon',
    'elephant', 'cannon', 'pawn', 'pawn', 'rook', 'pawn', 'elephant',
    'rook', 'horse', 'advisor', 'advisor', 'elephant', 'pawn', 'pawn', rightBack,
    'horse', 'cannon', 'pawn', 'pawn', taken, 'rook', rightWing,
  ];
  const game = restoreGame(JSON.stringify({ deal, moves }));
  assert.equal(game.keys.at(-1), 'blackx.x.kx..x...........a.p...px.x............a.eP.P.r.H.CR.......X....A.P.P....Ee....A..K...X');
  return game;
}

export function swapColors(game) {
  const turn = opposite(game.turn);
  const board = game.board.slice().reverse().map(piece => piece && { ...piece, side: opposite(piece.side) });
  const moves = game.moves.map(m => ({ side: opposite(m.side), check: m.check,
    captured: m.captured && { ...m.captured, side: opposite(m.captured.side) },
    from: 89 - m.from, to: 89 - m.to }));
  const keys = game.keys.map(key => (key.startsWith('red') ? 'black' : 'red') +
    [...key.slice(-SQUARES)].reverse().map(x => x === x.toUpperCase() ? x.toLowerCase() : x.toUpperCase()).join(''));
  return { ...game, turn, board, keys, moves };
}

export function assertRookChoice(report, rotated = false) {
  const square = at => rotated ? 89 - at : at;
  const find = to => report.candidates.find(c => c.from === square(49) && c.to === square(to));
  const horse = find(51), retreat = find(31), pawn = find(47);
  assert.deepEqual(report.best, { from: square(49), to: square(51) });
  assert.ok(horse && retreat && pawn);
  for (const choice of [horse, retreat, pawn]) assert.equal(choice.depth, report.depth);
  assert.ok(horse.score > retreat.score && retreat.score > pawn.score);
  if (report.depth >= 2) {
    assert.deepEqual(pawn.branches[0].reply, { from: square(53), to: square(47) });
  }
}
