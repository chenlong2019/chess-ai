import { canMove, isCheck } from './engine/ChessPieceRule.js';
import { moveToString, positionHash } from './engine/chess-ai.js';
import { moveKey, repetitionBans } from './engine/repetition.js';
import type { RecordMove } from './recordFormat';
import { encode } from './setup';
import type { GridPoint, Piece, PieceColor } from './types';
import type { restoreGameRecord } from './useGame';

export function samePoint(a: GridPoint, b: GridPoint) {
  return a.col === b.col && a.row === b.row;
}

export function namedMove(board: number[][], {from,to}: {from:GridPoint; to:GridPoint}) {
  return {from, to, name:moveToString({fx:from.col, fy:from.row, tx:to.col, ty:to.row, piece:board[from.row][from.col]})};
}

/** Preserve piece identities for long-chase adjudication in both live and study play. */
export function advanceBoard(position:{pieces:Piece[]; turn:PieceColor}, from:GridPoint, to:GridPoint) {
  const pieces = position.pieces.filter(p => !samePoint(p.at, to))
    .map(p => samePoint(p.at, from) ? { ...p, at: to } : p);
  const before = encode(position.pieces);
  const snapshot = {pieces:position.pieces, turn:position.turn, move:{from,to}, before,
    hash:positionHash(before,position.turn==='red'), after:encode(pieces)};
  return {pieces, snapshot};
}

// The rules index ranks from Red's baseline. Input points use Black's.
export function legalTargetsFor(rules: number[][], from: GridPoint, bans: ReadonlyMap<number, string>) {
  const points: GridPoint[] = [];
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 9; col++) {
      if (!bans.has(moveKey(from.col, from.row, col, row)) && canMove(rules, 9 - from.row, from.col, 9 - row, col)) {
        points.push({ row, col });
      }
    }
  }
  return points;
}

export function resolveBoardPress(pieces: Piece[], turn: PieceColor, selected: GridPoint | null, targets: GridPoint[], at: GridPoint) {
  if (pieces.some(piece => piece.color === turn && samePoint(piece.at, at))) {
    return { selected: selected && samePoint(selected, at) ? null : at };
  }
  if (selected && targets.some(point => samePoint(point, at))) {
    return { selected: null, move: [turn, selected.col, selected.row, at.col, at.row] as RecordMove };
  }
  return { selected, invalid: selected !== null };
}

type Review = ReturnType<typeof restoreGameRecord>['restored'];

export function studyBoardInput(review: Review, cursor: number, selected: GridPoint | null) {
  const { history } = review;
  const step = history[cursor];
  const { pieces, turn } = step ?? review;
  const hasKing = pieces.some(piece => piece.color === turn && piece.kind === 'king');
  const from = hasKing && selected && pieces.some(piece => piece.color === turn && samePoint(piece.at, selected)) ? selected : null;
  // Selecting another piece or tapping through a record requires no search.
  // Reuse the recorded board and only adjudicate repetitions through this ply.
  const board = from ? step?.before ?? history[cursor-1]?.after ?? encode(pieces) : null;
  const rules = board?.slice().reverse();
  const bans = board ? repetitionBans(history.slice(0, cursor), pieces, board, turn) : new Map<number, string>();
  const legalTargets = from && rules ? legalTargetsFor(rules, from, bans) : [];

  function press(at: GridPoint): { selected: GridPoint | null; move?: RecordMove; error?: string } {
    if (!hasKing) return { selected: null, error: '此局面已无合法着法' };
    const action = resolveBoardPress(pieces, turn, from, legalTargets, at);
    if (action.invalid && from && rules) {
      const ban = bans.get(moveKey(from.col, from.row, at.col, at.row));
      return { selected: from, error: ban ? ban + '须变着' : isCheck(rules, turn === 'red') ? '请先应将' : '不符合走棋规则' };
    }
    return action;
  }
  return { legalTargets, press };
}
