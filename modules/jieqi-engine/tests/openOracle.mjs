// 独立于搜索和估值，用实战裁判枚举合法走法。只在胜负已确定时提前结束一条证明。
import { createOpenGame, inCheck, legalTargets, opposite, playMove, SQUARES } from '../rules.ts';

export function endgame(pieces, turn = 'red') {
  const board = Array(SQUARES).fill(null);
  for (const [at, side, kind] of pieces) board[at] = { side, kind, hidden: false };
  return { ...createOpenGame(() => .999), board, turn, keys: [], check: inCheck(board, turn) };
}

// 每个深度都覆盖两种执色。第一局红方第三手已能取胜，后续迭代应停止。
export function* minimaxCases() {
  const cases = [
    [[67, 'red', 'king'], [12, 'black', 'king'], [25, 'red', 'advisor'], [44, 'red', 'cannon']],
    [[85, 'red', 'king'], [3, 'black', 'king'], [48, 'red', 'elephant'], [28, 'black', 'advisor'], [38, 'black', 'pawn']],
    [[86, 'red', 'king'], [4, 'black', 'king'], [14, 'red', 'rook'], [15, 'black', 'advisor'], [30, 'black', 'elephant']],
    [[85, 'red', 'king'], [5, 'black', 'king'], [58, 'red', 'advisor'], [39, 'black', 'horse'], [42, 'red', 'elephant']],
  ];
  for (const pieces of cases) for (const side of ['red', 'black']) {
    const game = endgame(pieces, side);
    for (const depth of [3, 4, 5]) {
      if (depth > 3 && pieces === cases[0] && side === 'red') continue;
      yield { game, depth };
    }
  }
}

export function* everyMove(game, capturesOnly = false) {
  for (let from = 0; from < SQUARES; from++) {
    if (game.board[from]?.side !== game.turn) continue;
    for (const to of legalTargets(game, from)) {
      if (!capturesOnly || game.board[to]) yield [from, to];
    }
  }
}

function immediateWin(game) {
  for (const move of everyMove(game)) {
    if (playMove(game, ...move).game.result?.winner === game.turn) return true;
  }
  return false;
}

// null 为一步胜局，排除出三手测试。空数组为三手内无必胜，非空为全部必胜首着。
export function winsInThree(game) {
  const winners = [];
  for (const move of everyMove(game)) {
    const next = playMove(game, ...move).game;
    if (next.result?.winner === game.turn) return null;
    if (next.result) continue;
    let forced = true;
    for (const reply of everyMove(next)) {
      if (!immediateWin(playMove(next, ...reply).game)) { forced = false; break; }
    }
    if (forced) winners.push(move);
  }
  return winners;
}

// 固定种子只决定摆子。筛题不看引擎输出，保留一定数量的无解对照，红黑旋转互换。
export function* tactics(count = 160, negatives = 40, seed = 718263) {
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const pick = list => list[Math.floor(random() * list.length)];
  const range = n => Array.from({ length: n }, (_, i) => i);
  for (let attempt = 0; count || negatives; attempt++) {
    if (attempt > 100000) throw new Error('未生成足够的全明测试题');
    const pieces = [];
    function put(side, kind, squares = range(SQUARES)) {
      let at;
      do { at = pick(squares); } while (pieces.some(p => p[0] === at));
      pieces.push([at, side, kind]);
    }
    const role = pick(['advisor', 'elephant']);
    put('black', 'king', [3, 4, 5, 12, 13, 14, 21, 22, 23]);
    put('red', 'king', [66, 67, 68, 75, 76, 77, 84, 85, 86]);
    put('red', role, range(36));
    put('red', pick(['rook', 'rook', 'cannon', 'horse']));
    if (random() < .8) put('red', pick(['rook', 'horse', 'pawn', 'advisor', 'elephant']), range(40));
    if (random() < .5) put('black', pick(['horse', 'pawn', 'elephant', 'advisor', 'rook', 'cannon']));
    if (random() < .35) put('black', pick(['pawn', 'advisor', 'elephant']));
    const red = endgame(pieces);
    if (red.check || inCheck(red.board, 'black')) continue;
    const winning = winsInThree(red);
    if (winning === null || !(winning.length ? count : negatives)) continue;
    if (winning.length) --count;
    else --negatives;
    yield { game: red, winning };
    const black = endgame(pieces.map(([at, side, kind]) => [SQUARES - 1 - at, opposite(side), kind]), 'black');
    yield { game: black, winning: winsInThree(black) };
  }
}
