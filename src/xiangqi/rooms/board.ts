/**
 * 联网对弈的棋盘层：本地独立重放 + 校验值。
 *
 * 服务端不认识象棋规则，只做序号与校验值对齐；真正「这一步是否合法」
 * 由两端各自用同一套引擎算出来，再用 positionHash 互相对账（PRD §6）。
 *
 * 校验值语义（与服务端 hashAt 对齐，务必保持一致）：
 *   hashAt(N)     = 走完 N 手、轮到第 N+1 手一方时的局面校验值
 *   move.prevHash = hashAt(N-1) / move.hash = hashAt(N)
 * 因此第 1 手的 prevHash 恒等于初始局面校验值。
 */
import { positionHash } from '../engine/chess-ai';
import { canMove, isCheck } from '../engine/ChessPieceRule';
import { drawReason } from '../engine/draw';
import { moveKey, repetitionBans } from '../engine/repetition';
import { decodeSetup, encode } from '../setup';
import type { GridPoint, Piece, PieceColor } from '../types';
import { initialBoard, opposite, type Color, type Point, type Score, type WireMove } from './protocol';

/** 与 useGame 的 history 单元同构，repetition/draw 判定直接复用。 */
export interface RoomHistoryStep {
  before: number[][];
  after: number[][];
  pieces: Piece[];
  turn: PieceColor;
  move: { from: GridPoint; to: GridPoint };
  hash: bigint;
  computer: boolean;
}

export interface RoomBoard {
  variant?: 'xiangqi';
  pieces: Piece[];
  turn: Color;
  history: RoomHistoryStep[];
  moves: WireMove[];
}

export class MoveError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const same = (a: GridPoint, b: GridPoint) => a.col === b.col && a.row === b.row;

/** 16 进制校验值。两端只要局面与行棋方一致，结果必然一致。 */
export function hashOf(board: number[][], turn: Color) {
  return positionHash(board, turn === 'red').toString(16);
}

export function initialRoomBoard(): RoomBoard {
  return { pieces: decodeSetup(initialBoard), turn: 'red', history: [], moves: [] };
}

export function boardHash(state: RoomBoard) {
  return hashOf(encode(state.pieces), state.turn);
}

export function initialRoomHash() {
  return hashOf(encode(initialRoomBoard().pieces), 'red');
}

export function bansFor(state: RoomBoard) {
  return repetitionBans(state.history, state.pieces, encode(state.pieces), state.turn);
}

const point = (at: GridPoint): Point => [at.col, at.row];

/** 与服务端一样，只在同一手内做几何校验；规则违规由两端各自判定。 */
export function applyRoomMove(
  state: RoomBoard, side: Color, from: Point, to: Point, requestId?: string,
): { board: RoomBoard; move: WireMove } {
  if (side !== state.turn) throw new MoveError('NOT_YOUR_TURN');
  const fromAt = { col: from[0], row: from[1] };
  const toAt = { col: to[0], row: to[1] };
  if (same(fromAt, toAt)) throw new MoveError('BAD_POINT');
  const owner = state.pieces.find(piece => same(piece.at, fromAt));
  if (!owner || owner.color !== side) throw new MoveError('ILLEGAL_MOVE');
  const before = encode(state.pieces);
  // rules 数组以红方底线为索引 0，与输入坐标差一次上下翻转。
  if (!canMove(before.slice().reverse(), 9 - fromAt.row, fromAt.col, 9 - toAt.row, toAt.col)) {
    throw new MoveError('ILLEGAL_MOVE');
  }
  const bans = bansFor(state);
  if (bans.has(moveKey(fromAt.col, fromAt.row, toAt.col, toAt.row))) throw new MoveError('FORBIDDEN_REPETITION');

  const pieces = state.pieces
    .filter(piece => !same(piece.at, toAt))
    .map(piece => (same(piece.at, fromAt) ? { ...piece, at: toAt } : piece));
  const step: RoomHistoryStep = {
    before, after: encode(pieces), pieces: state.pieces, turn: state.turn,
    move: { from: fromAt, to: toAt }, hash: positionHash(before, state.turn === 'red'), computer: false,
  };
  const move: WireMove = {
    step: state.moves.length + 1, side, from: [from[0], from[1]], to: [to[0], to[1]],
    prevHash: hashOf(before, state.turn),
    hash: hashOf(step.after, opposite(state.turn)),
    requestId,
  };
  return { board: { pieces, turn: opposite(state.turn), history: [...state.history, step], moves: [...state.moves, move] }, move };
}

/**
 * 在本地状态上追加服务端下发的一手。序号或前缀校验值对不上时抛错，
 * 由上层改用 SYNC 全量重建。
 */
export function appendRoomMove(state: RoomBoard, incoming: WireMove) {
  if (incoming.step !== state.moves.length + 1) throw new MoveError('BAD_STEP');
  const { board, move } = applyRoomMove(state, incoming.side, incoming.from, incoming.to, incoming.requestId);
  if (incoming.prevHash !== move.prevHash) throw new MoveError('HASH_MISMATCH');
  if (incoming.hash !== move.hash) throw new MoveError('HASH_MISMATCH');
  // These metadata belong to the authoritative commit, not the local prediction.
  if (incoming.elapsedMs !== undefined) move.elapsedMs = incoming.elapsedMs;
  if (incoming.ai) {
    move.ai = true;
    board.history[board.history.length - 1].computer = true;
  }
  return { board, move };
}

/** 从空局面重放整份着法；任何不一致都抛 HASH_MISMATCH。 */
export function replayRoomMoves(moves: WireMove[]) {
  let board = initialRoomBoard();
  for (const move of moves) board = appendRoomMove(board, move).board;
  return board;
}

export function legalTargets(state: RoomBoard, from: GridPoint): GridPoint[] {
  const piece = state.pieces.find(item => same(item.at, from));
  if (!piece || piece.color !== state.turn) return [];
  const rules = encode(state.pieces).slice().reverse();
  const bans = bansFor(state);
  const points: GridPoint[] = [];
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 9; col++) {
      if (bans.has(moveKey(from.col, from.row, col, row))) continue;
      if (canMove(rules, 9 - from.row, from.col, 9 - row, col)) points.push({ row, col });
    }
  }
  return points;
}

export function hasLegalMove(state: RoomBoard) {
  return state.pieces.some(piece => piece.color === state.turn && legalTargets(state, piece.at).length > 0);
}

const drawCodes: Record<string, string> = {
  'no attacking material': 'insufficient_material',
  threefold: 'repetition',
  '60 non-capture plies': 'quiet_60',
};

export type CheckNotice = '将军' | '绝杀' | '困毙' | '和棋';

/**
 * 走完一手后在本地裁决：绝杀 / 困毙 / 自然限着和棋。
 * 只有这里返回结果时才在 MOVE 里附带 result+reason，由对手 END_OK 确认。
 */
export function claimAfterMove(state: RoomBoard): { result: Score; reason: string } | null {
  const rules = encode(state.pieces).slice().reverse();
  if (!hasLegalMove(state)) {
    const check = isCheck(rules, state.turn === 'red');
    return { result: state.turn === 'red' ? '0-1' : '1-0', reason: check ? 'checkmate' : 'stalemate' };
  }
  const reason = drawReason(encode(state.pieces), state.turn, state.history);
  return reason ? { result: '1/2-1/2', reason: drawCodes[reason] ?? 'repetition' } : null;
}

/** 棋盘顶部提示：将军、绝杀、困毙、和棋。 */
export function boardNotice(state: RoomBoard): CheckNotice | null {
  const rules = encode(state.pieces).slice().reverse();
  const check = isCheck(rules, state.turn === 'red');
  if (!hasLegalMove(state)) return check ? '绝杀' : '困毙';
  if (drawReason(encode(state.pieces), state.turn, state.history)) return '和棋';
  return check ? '将军' : null;
}

/** Only call for a new live COMMIT. A replay or reconnect is silent. */
export function moveFeedback(state: RoomBoard) {
  const last = state.history[state.history.length - 1];
  const { col, row } = last.move.to;
  const label = boardNotice(state);
  const kind = label === '将军' || label === '绝杀' ? 'check' : last.before[row][col] ? 'capture' : 'move';
  return { label, kind } as const;
}

/** 把着法转成「炮二平五」这类中文记谱所需的坐标点。 */
export const movePoints = (move: Pick<WireMove, 'from' | 'to'>) => ({
  from: { col: move.from[0], row: move.from[1] } as GridPoint,
  to: { col: move.to[0], row: move.to[1] } as GridPoint,
});

export const pointOf = point;
