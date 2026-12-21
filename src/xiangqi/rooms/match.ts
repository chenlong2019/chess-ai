/** Room lifecycle is shared. Only this adapter selects a board and its move protocol. */
import { jieqiInitialHash, type Move } from '../../../modules/jieqi-engine/rules';
import { moveFeedback as jieqiFeedback } from '../../jieqi/labels';
import { appendJieqiMove, initialJieqiRoomBoard, jieqiTargets, type JieqiRoomBoard } from '../../jieqi/online';
import { decodeSetup } from '../setup';
import type { GridPoint } from '../types';
import {
  appendRoomMove, applyRoomMove, claimAfterMove, initialRoomBoard, initialRoomHash, legalTargets,
  moveFeedback, MoveError, type RoomBoard,
} from './board';
import type { Color, RoomVariant, WireMove } from './protocol';

export type MatchBoard = RoomBoard | JieqiRoomBoard;
export type MatchFeedback = ReturnType<typeof moveFeedback> & { motion?: Move };

export function opening(variant: RoomVariant, text?: string): MatchBoard {
  if (variant === 'jieqi') return initialJieqiRoomBoard();
  if (text) {
    try { return { pieces: decodeSetup(text), turn: 'red', history: [], moves: [] }; }
    catch { /* Fall back to the standard Xiangqi opening. */ }
  }
  return initialRoomBoard();
}

export function hashAtStep(board: MatchBoard, step: number) {
  if (step > 0) return board.moves[step - 1]?.hash ?? '';
  return board.variant === 'jieqi' ? jieqiInitialHash : initialRoomHash();
}

export function targetsFor(board: MatchBoard, from: GridPoint) {
  return board.variant === 'jieqi' ? jieqiTargets(board, from) : legalTargets(board, from);
}

export function appendMove(board: MatchBoard, move: WireMove, viewer: Color | null, legacyJieqi: boolean): MatchBoard {
  return board.variant === 'jieqi' ? appendJieqiMove(board, move, viewer, legacyJieqi) : appendRoomMove(board, move).board;
}

export function feedbackFor(board: MatchBoard): MatchFeedback {
  if (board.variant !== 'jieqi') return moveFeedback(board);
  const motion = board.position.moves.at(-1)!;
  return { ...jieqiFeedback(motion, board.position.result), motion };
}

export function prepareMove(board: MatchBoard, points: [GridPoint, GridPoint] | null, ai: boolean) {
  const step = board.moves.length + 1;
  const prevHash = hashAtStep(board, step - 1);
  if (ai && board.variant === 'jieqi') return { step, prevHash, ai };
  if (!points) throw new MoveError('ILLEGAL_MOVE');
  const [from, to] = points;
  const coords = { from: [from.col, from.row], to: [to.col, to.row] } as const;
  if (board.variant === 'jieqi') {
    if (!jieqiTargets(board, from).some(p => p.col === to.col && p.row === to.row)) throw new MoveError('ILLEGAL_MOVE');
    return { step, prevHash, ...coords };
  }
  const applied = applyRoomMove(board, board.turn, [...coords.from], [...coords.to]);
  return { step, prevHash: applied.move.prevHash, ...coords, hash: applied.move.hash, ...(ai && { ai }), ...claimAfterMove(applied.board) };
}
