/** 揭棋规则。0 是黑方左上角，逐行编号，89 是红方右下角。 */
export const FILES = 9;
export const RANKS = 10;
export const SQUARES = FILES * RANKS;
export const NO_CAPTURE_LIMIT = 120;
export type Side = 'red' | 'black';
export type Role = 'rook' | 'horse' | 'elephant' | 'advisor' | 'cannon' | 'pawn';
export type Kind = Role | 'king';
// 棋盘是公开信息。暗子只保留原位走法，底牌单独放在 Game.deal，落子后才取出。
export type Piece =
  | Readonly<{ side: Side; hidden: true; origin: Role }>
  | Readonly<{ side: Side; hidden: false; kind: Kind }>;
export const movingKind = (piece: Piece): Kind => piece.hidden ? piece.origin : piece.kind;
export type Board = readonly (Piece | null)[];
export type Result =
  | { winner: Side; reason: 'mate' | 'stalemate' | 'resign' | 'perpetual' }
  | { winner: null; reason: 'agreement' | 'repetition' | 'noCapture' | 'bareKings' };
export type CapturedPiece = Readonly<
  | { side: Side; kind: Kind; wasHidden: false }
  | { side: Side; kind: Role | 'hidden'; wasHidden: true }
>;
export type Move = Readonly<{
  from: number; to: number; side: Side; kind: Kind;
  revealed: Role | null; captured: CapturedPiece | null; check: boolean;
}>;
export type Position = Readonly<{ board: Board; turn: Side; result: Result | null }>;
// 保存落子前的不可变引用。不能从吃子或揭子后的局面反推之前的重复局面记录。
type PlayedMove = Move & Readonly<{ before: Pick<Game, 'board' | 'keys' | 'quietPlies' | 'check'> }>;
export type Game = Position & Readonly<{
  deal: readonly Role[];
  moves: readonly PlayedMove[];
  keys: readonly string[];
  quietPlies: number;
  check: boolean;
}>;
/** 联网棋手与观众只持有公开棋局。before 同样只引用先前的公开棋盘。 */
export type PublicGame = Omit<Game, 'deal'>;
// null 表示未吃暗子。hidden 表示吃到了暗子，但当前接收者无权得知棋种。
export type Reveals = Readonly<{ moving: Role | null; captured: Role | 'hidden' | null }>;

export function revealsForViewer(reveals: Reveals, isMover: boolean): Reveals {
  const { moving, captured } = reveals;
  // 只遮住合法的棋种，伪造的字段仍由 replayPublicMove 拒绝。
  return !isMover && captured && captured !== 'hidden' && roles.includes(captured) ? { moving, captured: 'hidden' } : reveals;
}

export const opposite = (side: Side): Side => side === 'red' ? 'black' : 'red';
const file = (at: number) => at % FILES;
const rank = (at: number) => Math.floor(at / FILES);
const onBoard = (at: number) => Number.isInteger(at) && at >= 0 && at < SQUARES;
const homeFiles = [0, 1, 2, 3, 5, 6, 7, 8];
const roles: Role[] = [
  'rook', 'horse', 'elephant', 'advisor', 'advisor', 'elephant', 'horse', 'rook',
  'cannon', 'cannon', 'pawn', 'pawn', 'pawn', 'pawn', 'pawn',
];
const blackSlots = [...homeFiles, 19, 25, 27, 29, 31, 33, 35];
const slots = [...blackSlots, ...blackSlots.map(at => (9 - rank(at)) * FILES + file(at))];

function shuffled(random: () => number, pieces = roles.slice()) {
  for (let i = pieces.length - 1; i > 0; --i) {
    const j = Math.floor(random() * (i + 1));
    [pieces[i], pieces[j]] = [pieces[j], pieces[i]];
  }
  return pieces;
}

export function createPublicGame(): PublicGame {
  const board: (Piece | null)[] = Array(SQUARES).fill(null);
  board[4] = { side: 'black', kind: 'king', hidden: false };
  board[85] = { side: 'red', kind: 'king', hidden: false };
  slots.forEach((at, index) => {
    board[at] = { side: index < roles.length ? 'black' : 'red', hidden: true, origin: roles[index % roles.length] };
  });
  return { board, turn: 'red', check: false, moves: [], quietPlies: 0, keys: [positionKey(board, 'red')], result: null };
}

function start(deal: readonly Role[]): Game {
  return { ...createPublicGame(), deal };
}

export function createGame(random: () => number = Math.random): Game {
  return start([...shuffled(random), ...shuffled(random)]);
}

function intervening(board: Board, from: number, to: number) {
  const step = Math.sign(to - from) * (file(from) === file(to) ? FILES : 1);
  let count = 0;
  for (let i = from + step; i !== to; i += step) if (board[i]) count++;
  return count;
}

// 同一套几何规则用于将军检测和实际移动。调用方保证起终点在盘内且不同。
function reaches(board: Board, piece: Piece, from: number, to: number): boolean {
  const dx = file(to) - file(from), dy = rank(to) - rank(from);
  const x = Math.abs(dx), y = Math.abs(dy);
  const red = piece.side === 'red';
  const palace = file(to) >= 3 && file(to) <= 5 && (red ? rank(to) >= 7 : rank(to) <= 2);
  switch (movingKind(piece)) {
    case 'king':
      if (!dx && isKing(board[to])) return intervening(board, from, to) === 0;
      return palace && x + y === 1;
    case 'advisor':
      return x === 1 && y === 1 && (!piece.hidden || palace);
    case 'elephant':
      return x === 2 && y === 2 && !board[(from + to) / 2] &&
        (!piece.hidden || (red ? rank(to) >= 5 : rank(to) <= 4));
    case 'horse':
      return x * y === 2 && !board[from + (x === 2 ? dx / 2 : FILES * dy / 2)];
    case 'rook':
      return (!x || !y) && intervening(board, from, to) === 0;
    case 'cannon':
      return (!x || !y) && intervening(board, from, to) === (board[to] ? 1 : 0);
    case 'pawn':
      return (!dx && dy === (red ? -1 : 1)) || (!dy && x === 1 && (red ? rank(from) <= 4 : rank(from) >= 5));
  }
}

function isKing(piece: Piece | null) {
  return piece !== null && !piece.hidden && piece.kind === 'king';
}

export function inCheck(board: Board, side: Side) {
  const king = board.findIndex(piece => piece?.side === side && isKing(piece));
  return king < 0 || board.some((piece, at) => piece && piece.side !== side && reaches(board, piece, at, king));
}

function legal(board: Board, piece: Piece, from: number, to: number) {
  if (from === to || board[to]?.side === piece.side || isKing(board[to]) || !reaches(board, piece, from, to)) return false;
  // 试走只检查己方将帅是否安全，暗子占位即可，不能提前取底牌。
  const next = board.slice();
  next[from] = null;
  next[to] = piece;
  return !inCheck(next, piece.side);
}

export function legalTargets(position: Position, from: number) {
  const { board, turn, result } = position;
  const piece = board[from];
  const targets: number[] = [];
  if (!result && onBoard(from) && piece?.side === turn) {
    for (let to = 0; to < SQUARES; to++) if (legal(board, piece, from, to)) targets.push(to);
  }
  return targets;
}

function hasMove(board: Board, side: Side) {
  return board.some((piece, from) => {
    if (piece?.side !== side) return false;
    for (let to = 0; to < SQUARES; to++) if (legal(board, piece, from, to)) return true;
    return false;
  });
}

const symbols: Record<Kind, string> = { king: 'k', advisor: 'a', elephant: 'e', horse: 'h', rook: 'r', cannon: 'c', pawn: 'p' };
function positionKey(board: Board, turn: Side) {
  return turn + board.map(piece => {
    if (!piece) return '.';
    const symbol = piece.hidden ? 'x' : symbols[piece.kind];
    return piece.side === 'red' ? symbol.toUpperCase() : symbol;
  }).join('');
}

function adjudicate(board: Board, turn: Side, check: boolean, keys: readonly string[], moves: readonly Move[], quietPlies: number): Result | null {
  if (!hasMove(board, turn)) return { winner: opposite(turn), reason: check ? 'mate' : 'stalemate' };
  if (board.every(piece => !piece || isKing(piece))) return { winner: null, reason: 'bareKings' };
  const key = keys[keys.length - 1];
  const first = keys.indexOf(key);
  if (first < keys.length - 1 && keys.indexOf(key, first + 1) < keys.length - 1) {
    // 自第一次出现至第三次出现，两段循环都必须连续将军才能判长将。
    const cycleLength = keys.length - 1 - first;
    const cycle = moves.slice(-cycleLength);
    const checks = (side: Side) => cycle.every(move => move.side !== side || move.check);
    const red = checks('red'), black = checks('black');
    if (red !== black) return { winner: red ? 'black' : 'red', reason: 'perpetual' };
    return { winner: null, reason: 'repetition' };
  }
  return quietPlies >= NO_CAPTURE_LIMIT ? { winner: null, reason: 'noCapture' } : null;
}

/** 按被吃方归类，保留吃子顺序和每枚棋子被吃当时的明暗状态。 */
export function capturedPieces(moves: readonly Move[]) {
  const pieces: Record<Side, CapturedPiece[]> = { red: [], black: [] };
  for (const { captured } of moves) {
    if (captured) pieces[captured.side].push(captured);
  }
  return pieces;
}

// 裁判与公开重放共用全部判定和局面更新，唯一的区别是本手已揭身份的来源。
function advance(game: PublicGame, from: number, to: number, uncover: () => Role, taken: () => Role | 'hidden') {
  const piece = game.board[from];
  if (game.result || !onBoard(from) || !onBoard(to) || piece?.side !== game.turn || !legal(game.board, piece, from, to)) return null;
  const target = game.board[to];
  const revealed = piece.hidden ? uncover() : null;
  const captured: CapturedPiece | null = !target ? null : target.hidden
    ? { side: target.side, kind: taken(), wasHidden: true }
    : { side: target.side, kind: target.kind, wasHidden: false };
  const board = game.board.slice();
  board[from] = null;
  board[to] = revealed ? { side: piece.side, kind: revealed, hidden: false } : piece;
  const turn = opposite(game.turn);
  const check = inCheck(board, turn);
  const move: PlayedMove = {
    from, to, side: piece.side, kind: movingKind(piece), revealed, captured, check,
    before: { board: game.board, keys: game.keys, quietPlies: game.quietPlies, check: game.check },
  };
  const moves = [...game.moves, move];
  const key = positionKey(board, turn);
  // 吃子、揭子都不可逆，之前的局面不可能重复。
  const keys = target || revealed ? [key] : [...game.keys, key];
  const quietPlies = target ? 0 : game.quietPlies + 1;
  const result = adjudicate(board, turn, check, keys, moves, quietPlies);
  return { game: { board, turn, moves, keys, quietPlies, check, result }, move };
}

export type MoveResult = { game: Game; move: Move };

export function playMove(game: Game, from: number, to: number): MoveResult | null {
  const next = advance(game, from, to, () => game.deal[slots.indexOf(from)], () => game.deal[slots.indexOf(to)]);
  return next && { game: { ...next.game, deal: game.deal }, move: next.move };
}

/** 从裁判着法提取新增身份。对外发送前必须按接收者过滤暗吃信息。 */
export function publicReveals(move: Move): Reveals {
  const taken = move.captured;
  return { moving: move.revealed, captured: taken?.wasHidden ? taken.kind : null };
}

function validReveal(game: PublicGame, at: number, role: Role | null) {
  const piece = game.board[at];
  if (!piece?.hidden) return role === null;
  if (!role || !roles.includes(role)) return false;
  // 仅统计当前视角已知的明子和被吃棋子，未知暗子不能占用某一棋种的名额。
  let left = roles.filter(kind => kind === role).length;
  for (const p of game.board) if (p?.side === piece.side && !p.hidden && p.kind === role) left--;
  for (const { captured } of game.moves) if (captured?.side === piece.side && captured.kind === role) left--;
  return left > 0;
}

export function replayPublicMove(game: PublicGame, from: number, to: number, reveals: Reveals): PublicGame | null {
  if (!reveals || !validReveal(game, from, reveals.moving)) return null;
  if (reveals.captured === 'hidden' ? !game.board[to]?.hidden : !validReveal(game, to, reveals.captured)) return null;
  return advance(game, from, to, () => reveals.moving!, () => reveals.captured!)?.game ?? null;
}

function positionCursor(game: PublicGame, previous: string, hiddenCapture: Role | 'hidden') {
  const last = game.moves.at(-1);
  const captured = last?.captured;
  const visible = captured?.wasHidden ? hiddenCapture : captured?.kind;
  const text = `${previous}|${game.keys.at(-1)}|${game.moves.length}|${last?.from}|${last?.to}|${visible}`;
  let sum = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) sum = Math.imul(sum ^ text.charCodeAt(i), 0x01000193);
  return (sum >>> 0).toString(16).padStart(8, '0');
}

/** 双方和观战者共用游标。暗吃身份不进入本手及后续任何一手的校验值。 */
export function publicHash(game: PublicGame, previous = '') {
  return positionCursor(game, previous, 'hidden');
}

/** 仅用于读取旧服务或旧棋谱。旧版游标包含当时下发的暗吃身份。 */
export function legacyJieqiHash(game: PublicGame, previous: string, reveals: Reveals) {
  return positionCursor(game, previous, reveals.captured ?? 'hidden');
}

export const jieqiInitialBoard = createPublicGame().keys[0];
export const jieqiInitialHash = publicHash(createPublicGame());

/** 仅用于已结束的棋谱。旧档未记录未动暗子的身份，按剩余牌组固定补齐，所有变着共用同一副牌。 */
export function reviewGame(game: PublicGame, original?: readonly Role[]): Game {
  if (original !== undefined && (!Array.isArray(original) || original.length !== slots.length)) throw new Error('复盘底牌不完整');
  const known = new Map<number, Role>();
  for (const { from, to, revealed, captured } of game.moves) {
    if (revealed) known.set(from, revealed);
    if (captured?.wasHidden && captured.kind !== 'hidden') known.set(to, captured.kind);
  }
  const deal: Role[] = [];
  // 旧档模拟只为复盘提供稳定的走法，不参与联网发牌。
  let seed = parseInt(publicHash(game), 16);
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (const offset of [0, roles.length]) {
    const left = roles.slice();
    for (let i = offset; i < offset + roles.length; i++) {
      const seen = known.get(slots[i]);
      const kind = original ? original[i] : seen;
      if (!original && !kind) continue;
      const index = kind ? left.indexOf(kind) : -1;
      if (index < 0 || (seen && seen !== kind)) throw new Error('复盘底牌与棋谱不符');
      deal[i] = left.splice(index, 1)[0];
    }
    shuffled(random, left);
    for (let i = offset; i < offset + roles.length; i++) deal[i] ??= left.pop()!;
  }
  return { ...game, deal };
}

export function canUndo(game: Game) {
  return game.moves.length > 0 && game.result?.reason !== 'resign' && game.result?.reason !== 'agreement';
}

/** 本机双人对弈每次退一手。保留原底牌，重走时揭出的身份不变。 */
export function undoMove(game: Game): Game {
  if (!canUndo(game)) return game;
  const last = game.moves[game.moves.length - 1];
  return { ...last.before, turn: last.side, deal: game.deal, moves: game.moves.slice(0, -1), result: null };
}

export function endGame(game: Game, reason: 'resign' | 'agreement'): Game {
  if (game.result) return game;
  const result: Result = reason === 'resign' ? { winner: opposite(game.turn), reason } : { winner: null, reason };
  return { ...game, result };
}

/** 只供本机续局使用，含私有底牌。用初始发牌和逐手校验重建局面。 */
export function saveGame(game: Game) {
  return JSON.stringify({ deal: game.deal, moves: game.moves.map(({ from, to }) => [from, to]), end: game.result?.reason });
}

export function restoreGame(raw: string): Game | null {
  try {
    const { deal, moves, end } = JSON.parse(raw);
    if (!Array.isArray(deal) || deal.length !== slots.length || !Array.isArray(moves)) return null;
    const expected = roles.slice().sort().join(',');
    for (const offset of [0, roles.length]) {
      const hand = deal.slice(offset, offset + roles.length);
      if (!hand.every(role => roles.includes(role)) || hand.sort().join(',') !== expected) return null;
    }
    let game = start(deal);
    for (const pair of moves) {
      if (!Array.isArray(pair) || pair.length !== 2) return null;
      const next = playMove(game, pair[0], pair[1]);
      if (!next) return null;
      game = next.game;
    }
    if (end === 'resign' || end === 'agreement') game = endGame(game, end);
    return game.result?.reason === end ? game : null;
  } catch {
    return null;
  }
}
