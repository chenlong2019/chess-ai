import {
  createPublicGame, FILES, jieqiInitialHash, legalTargets, publicHash, replayPublicMove,
  type PublicGame, type Reveals, type Role, type Side,
} from '../../modules/jieqi-engine/rules';
import type { Point, WireMove } from '../xiangqi/rooms/protocol';
import type { GridPoint } from '../xiangqi/types';

export interface JieqiRoomBoard {
  variant: 'jieqi';
  position: PublicGame;
  turn: Side;
  moves: WireMove[];
}

export const square = ([x, y]: Point) => y * FILES + x;
export const grid = (at: number): GridPoint => ({ col: at % FILES, row: Math.floor(at / FILES) });
export const initialJieqiRoomBoard = (): JieqiRoomBoard => ({
  variant: 'jieqi', position: createPublicGame(), turn: 'red', moves: [],
});

// Only retain these two fields. The shared rules verify the roles and remaining piece counts on replay.
export function readReveals(raw: Record<string, unknown>): Reveals {
  return { moving: raw.moving as Role | null, captured: raw.captured as Role | null };
}

export function appendJieqiMove(state: JieqiRoomBoard, move: WireMove): JieqiRoomBoard {
  const previous = state.moves.at(-1)?.hash ?? jieqiInitialHash;
  if (move.step !== state.moves.length + 1 || move.side !== state.turn || !move.reveals || move.prevHash !== previous) {
    throw new Error('JIEQI_SYNC_FAILED');
  }
  const position = replayPublicMove(state.position, square(move.from), square(move.to), move.reveals);
  if (!position || publicHash(position, previous) !== move.hash) throw new Error('JIEQI_SYNC_FAILED');
  return { variant: 'jieqi', position, turn: position.turn, moves: [...state.moves, move] };
}

export function jieqiTargets(state: JieqiRoomBoard, from: GridPoint) {
  return legalTargets(state.position, square([from.col, from.row])).map(grid);
}
