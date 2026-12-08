import { canMove, isCheck } from './engine/ChessPieceRule.js';
import { moveKey, repetitionBans } from './engine/repetition.js';
import type { RecordMove } from './recordFormat';
import { encode } from './setup';
import type { GridPoint, Piece, PieceColor } from './types';
import type { restoreGameRecord } from './useGame';

export function samePoint(a: GridPoint, b: GridPoint) {
  return a.col === b.col && a.row === b.row;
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
