/** Coordinates are independent of screen orientation. Row 0 is Black's home rank. */
export type Side = 'red' | 'black';
export type Board = readonly (readonly number[])[];
export type Finish = 'mate' | 'stalemate' | 'draw' | 'red-resigned' | 'black-resigned' | 'no-permitted-move';
export type GameInput = string | ((
  | { board: Board; turn: Side; fen?: never }
  | { fen?: string; board?: never; turn?: never }
) & { moves?: readonly string[]; finish?: Finish });

export const initialFen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
const letters = ' RNBAKCPrnbakcp';
const glyphs = ' 车马相仕帅炮兵车马象士将炮卒';
export interface Position { cells: readonly number[]; turn: Side; quietPlies?: number; fullmove?: number }
export interface Step {
  before: Position; after: Position; from: number; to: number; piece: number; captured: number; name: string;
}
export const col = (square: number) => square % 9;
export const row = (square: number) => Math.floor(square / 9);
export const other = (side: Side) => side === 'red' ? 'black' : 'red';
export const color = (piece: number): Side => piece <= 7 ? 'red' : 'black';
export const kind = (piece: number) => piece > 7 ? piece - 7 : piece;
export const glyph = (piece: number) => glyphs[piece];
export const sideName = (side: Side) => side === 'red' ? '红方' : '黑方';
export const pieceName = (piece: number) => sideName(color(piece))[0] + glyph(piece);
const numeral = (n: number, side: Side) => side === 'red' ? '零一二三四五六七八九'[n] : String(n);
const fileName = (at: number, side: Side) => numeral(side === 'red' ? 9 - col(at) : col(at) + 1, side);

function readFen(fen: string): Position {
  if (typeof fen !== 'string' || fen.length > 256) throw Error('FEN 格式无效');
  const [placement, turn, ...rest] = fen.trim().split(/\s+/);
  if (!['w', 'r', 'b'].includes(turn)) throw Error('FEN 需要指定行棋方 w 或 b');
  const counters = rest[0] === '-' && rest[1] === '-' ? rest.slice(2) : rest;
  const [quiet = '0', full = '1'] = counters;
  if ((counters.length !== 0 && counters.length !== 2) || !/^\d+$/.test(quiet) || !/^\d+$/.test(full) ||
    Number(quiet) > 119 || Number(full) > 100000) throw Error('FEN 计数无效');
  const board = placement.replace(/[hHeE]/g, ch => ({h:'n', H:'N', e:'b', E:'B'})[ch]!).split('/').map(rank =>
    Array.from(rank).flatMap(ch => /^[1-9]$/.test(ch) ? Array<number>(Number(ch)).fill(0) : [letters.indexOf(ch)]));
  return {...readBoard(board, turn === 'b' ? 'black' : 'red'), quietPlies:Number(quiet), fullmove:Math.max(1, Number(full))};
}

function readBoard(board: Board, turn: Side): Position {
  if (turn !== 'red' && turn !== 'black') throw Error('行棋方应为 red 或 black');
  if (!Array.isArray(board) || board.length !== 10 || board.some(rank => !Array.isArray(rank) || rank.length !== 9))
    throw Error('棋盘应为 10 行 9 列');
  const cells = board.flat();
  if (cells.length !== 90 || cells.some(n => !Number.isInteger(n) || n < 0 || n > 14)) throw Error('棋子编码应为 0 到 14');
  for (const side of ['red', 'black'] as const) {
    const offset = side === 'red' ? 0 : 7;
    const king = cells.indexOf(5 + offset);
    if (king < 0 || cells.lastIndexOf(5 + offset) !== king || !palace(king, side)) throw Error('双方九宫内各需一枚将帅');
    for (const k of [1, 2, 3, 4, 6, 7]) {
      if (cells.filter(p => p === k + offset).length > (k === 7 ? 5 : 2)) throw Error('同类棋子超出数量上限');
    }
  }
  const uncrossed = new Set<number>();
  cells.forEach((piece, at) => {
    if (!piece) return;
    const x = col(at), y = color(piece) === 'red' ? 9 - row(at) : row(at);
    if (kind(piece) === 4 && !(y === 1 && x === 4 || (y === 0 || y === 2) && (x === 3 || x === 5)))
      throw Error('仕士应在己方九宫的四角或中心');
    if (kind(piece) === 3 && !((y === 0 || y === 4) && (x === 2 || x === 6) || y === 2 && x % 4 === 0))
      throw Error('相象应在己方七个象位之一');
    if (kind(piece) === 7 && y < 5) {
      const file = piece * 9 + x;
      if (y < 3 || x % 2 || uncrossed.has(file)) throw Error('未过河的兵卒位置无效');
      uncrossed.add(file);
    }
  });
  if (inCheck(cells, other(turn))) throw Error('请检查将帅位置和行棋方，后走方不能处于被将军状态');
  return { cells, turn };
}

export function toFen({cells, turn, quietPlies = 0, fullmove = 1}: Position) {
  const ranks = Array.from({length:10}, (_, i) => cells.slice(i * 9, i * 9 + 9).map(n => letters[n]).join('')
    .replace(/ +/g, blanks => String(blanks.length)));
  return `${ranks.join('/')} ${turn === 'red' ? 'w' : 'b'} - - ${quietPlies} ${fullmove}`;
}

export function iccs(from: number, to: number) {
  return [from, to].map(at => 'abcdefghi'[col(at)] + (9 - row(at))).join('');
}

function notation({cells, turn}: Position, from: number, to: number) {
  const piece = cells[from];
  const same = cells.flatMap((p, at) => p === piece && col(at) === col(from) ? [at] : []);
  if (turn === 'black') same.reverse();
  let start = glyph(piece) + fileName(from, turn);
  if (same.length >= 2 && [1, 2, 6, 7].includes(kind(piece))) {
    const idx = same.indexOf(from);
    const prefix = idx === 0 ? '前' : idx === same.length - 1 ? '后' : same.length === 3 ? '中' : numeral(idx + 1, turn);
    start = prefix + glyph(piece);
    if (kind(piece) === 7 && cells.some((p, i) => p === piece && col(i) !== col(from) &&
      cells.some((q, j) => q === p && j !== i && col(i) === col(j)))) start += fileName(from, turn);
  }
  const advance = (row(from) - row(to)) * (turn === 'red' ? 1 : -1);
  const direction = advance === 0 ? '平' : advance > 0 ? '进' : '退';
  return start + direction + (col(from) === col(to) ? numeral(Math.abs(advance), turn) : fileName(to, turn));
}

const palace = (at: number, side: Side) => col(at) >= 3 && col(at) <= 5 && (side === 'red' ? row(at) >= 7 : row(at) <= 2);
export const crossed = (at: number, side: Side) => side === 'red' ? row(at) < 5 : row(at) >= 5;

/** Geometry for commentary, including a friendly occupied target when describing protection. */
export function reaches(cells: readonly number[], from: number, to: number) {
  const piece = cells[from];
  if (!piece || from === to) return false;
  const side = color(piece), dx = col(to) - col(from), dy = row(to) - row(from);
  const x = Math.abs(dx), y = Math.abs(dy);
  switch (kind(piece)) {
    case 2: return x * y === 2 && !cells[from + (x === 2 ? dx / 2 : dy / 2 * 9)];
    case 3: return x === 2 && y === 2 && !crossed(to, side) && !cells[(from + to) / 2];
    case 4: return x === 1 && y === 1 && palace(to, side);
    case 5: return x + y === 1 && palace(to, side);
    case 7: return (x === 0 && dy === (side === 'red' ? -1 : 1)) || (y === 0 && x === 1 && crossed(from, side));
    default: {
      if (x && y) return false;
      const step = Math.sign(to - from) * (x ? 1 : 9);
      let screens = 0;
      for (let i = from + step; i !== to; i += step) if (cells[i]) screens++;
      return screens === (kind(piece) === 6 && cells[to] ? 1 : 0);
    }
  }
}

export function inCheck(cells: readonly number[], side: Side) {
  const king = cells.indexOf(side === 'red' ? 5 : 12);
  const enemy = cells.indexOf(side === 'red' ? 12 : 5);
  if (col(king) === col(enemy) && !cells.some((p, i) => p && col(i) === col(king) &&
    i > Math.min(king, enemy) && i < Math.max(king, enemy))) return true;
  return cells.some((p, i) => p && color(p) !== side && reaches(cells, i, king));
}

export function legal({cells, turn}: Position, from: number, to: number) {
  if (!cells[from] || color(cells[from]) !== turn || (cells[to] && color(cells[to]) === turn) ||
    kind(cells[to]) === 5 || !reaches(cells, from, to)) return false;
  const next = cells.slice();
  next[to] = next[from];
  next[from] = 0;
  return !inCheck(next, turn);
}

export function play(before: Position, code: string): Step {
  if (typeof code !== 'string' || !/^[a-i]\d-?[a-i]\d$/i.test(code)) throw Error('着法需要 ICCS 坐标，如 h2e2');
  const move = code.toLowerCase().replace('-', '');
  const at = (i: number) => (9 - Number(move[i + 1])) * 9 + move.charCodeAt(i) - 97;
  const from = at(0), to = at(2);
  if (!legal(before, from, to)) throw Error(`不合法的着法 ${code}`);
  const cells = before.cells.slice(), piece = cells[from], captured = cells[to];
  cells[to] = piece;
  cells[from] = 0;
  const after: Position = {cells, turn:other(before.turn), quietPlies:captured ? 0 : (before.quietPlies ?? 0) + 1,
    fullmove:(before.fullmove ?? 1) + (before.turn === 'black' ? 1 : 0)};
  return { before, after, from, to, piece, captured, name:notation(before, from, to) };
}

const results: readonly Finish[] = ['mate', 'stalemate', 'draw', 'red-resigned', 'black-resigned', 'no-permitted-move'];

export function readGame(input: GameInput) {
  const game = typeof input === 'string' ? {fen:input} : input;
  if (!game || typeof game !== 'object' || Array.isArray(game)) throw Error('请传入 FEN 或棋局对象');
  if (game.moves !== undefined && !Array.isArray(game.moves)) throw Error('着法应为 ICCS 数组');
  if (game.finish !== undefined && !results.includes(game.finish)) throw Error('无效的终局结果');
  if (game.board !== undefined && game.fen !== undefined) throw Error('棋盘和 FEN 只能指定一种');
  if (game.board === undefined && game.turn !== undefined) throw Error('使用 turn 时请提供棋盘');
  const origin = game.board !== undefined ? readBoard(game.board, game.turn) : readFen(game.fen === undefined ? initialFen : game.fen);
  let current = origin;
  let last: Step | undefined, previous: Step | undefined;
  for (const move of game.moves ?? []) {
    previous = last;
    last = play(current, move);
    current = last.after;
  }
  return {origin, current, last, previous, finish:game.finish};
}
