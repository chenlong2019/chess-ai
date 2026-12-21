import {
  createPublicGame, FILES, jieqiInitialHash, legacyJieqiHash, legalTargets, publicHash, replayPublicMove, revealsForViewer,
  type PublicGame, type Reveals, type Side,
} from '../../modules/jieqi-engine/rules';
import type { JieqiArchive, Point, WireMove } from '../xiangqi/rooms/protocol';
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
  return { moving: raw.moving as Reveals['moving'], captured: raw.captured as Reveals['captured'] };
}

export function appendJieqiMove(state: JieqiRoomBoard, move: WireMove, viewer: Side | null, legacy: boolean): JieqiRoomBoard {
  const previous = state.moves.at(-1)?.hash ?? jieqiInitialHash;
  if (move.step !== state.moves.length + 1 || move.side !== state.turn || !move.reveals || move.prevHash !== previous) {
    throw new Error('JIEQI_SYNC_FAILED');
  }
  const reveals = revealsForViewer(move.reveals, viewer === move.side);
  const position = replayPublicMove(state.position, square(move.from), square(move.to), reveals);
  if (!position || (legacy ? legacyJieqiHash(position, previous, move.reveals) : publicHash(position, previous)) !== move.hash) {
    throw new Error('JIEQI_SYNC_FAILED');
  }
  return { variant: 'jieqi', position, turn: position.turn, moves: [...state.moves, { ...move, reveals }] };
}

/** Only completed records go through this path. During play appendJieqiMove applies the seat's visibility. */
export function replayJieqiRecord(moves: JieqiArchive['record']['moves'], hash: string, legacy: boolean) {
  let game = createPublicGame();
  let cursor = jieqiInitialHash;
  let oldCursor = jieqiInitialHash;
  const record = moves.map(({ side, from, to, reveals }) => {
    const identities = readReveals(reveals);
    const next = side === game.turn && replayPublicMove(game, square(from), square(to), identities);
    if (!next) throw new Error('揭棋棋谱着法错误');
    game = next;
    cursor = publicHash(game, cursor);
    if (legacy) oldCursor = legacyJieqiHash(game, oldCursor, reveals);
    return { side, from, to, reveals: identities };
  });
  if (hash !== (legacy ? oldCursor : cursor)) throw new Error('揭棋棋谱校验失败');
  return { game, moves: record, hash: cursor };
}

export function jieqiTargets(state: JieqiRoomBoard, from: GridPoint) {
  return legalTargets(state.position, square([from.col, from.row])).map(grid);
}
