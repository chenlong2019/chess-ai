import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { capturedPieces, legalTargets, type Move, type PublicGame } from '../../modules/jieqi-engine/rules';
import type { RoomSession } from '../xiangqi/rooms/session';
import { CaptureRow } from './CapturedPieces';
import { JieqiBoard } from './JieqiBoard';
import { grid, type JieqiRoomBoard } from './online';

type BoardProps = {
  position: PublicGame; width: number; rowHeight: number; flipped: boolean; dark: boolean;
  motion?: Move | null; rewind?: Move | null; onMotionEnd?: (move: Move) => void; onMove?: (from: number, to: number) => void;
};
const noop = () => {};

/** Board rendering only needs the visible position. The caller handles live submissions or local review moves. */
export function PublicBoard({ position, width, rowHeight, flipped, dark, motion = null, rewind, onMotionEnd = noop, onMove }: BoardProps) {
  const { board, turn, moves } = position;
  const enabled = !!onMove && !motion && !rewind && !position.result;
  const surface = useMemo(() => ({ position, enabled, flipped, width }), [position, enabled, flipped, width]);
  const [selection, setSelection] = useState<{ at: number; surface: typeof surface } | null>(null);
  const selected = selection?.surface === surface ? selection.at : null;
  const targets = useMemo(() => selected == null ? [] : legalTargets(position, selected), [position, selected]);
  const captures = useMemo(() => capturedPieces(moves), [moves]);
  const size = Math.min(rowHeight - 10, (width - 8) / Math.max(1, captures.red.length, captures.black.length));
  function onPoint(at: number) {
    if (!enabled) return;
    if (board[at]?.side === turn) {
      setSelection(selected === at ? null : { at, surface });
    } else if (selected !== null) {
      if (targets.includes(at)) setSelection(null);
      onMove?.(selected, at);
    }
  }
  return <View style={{ width }}>
    <CaptureRow top pieces={flipped ? captures.black : captures.red} size={size} height={rowHeight} />
    <JieqiBoard board={board} turn={turn} moves={moves} size={width} flipped={flipped} dark={dark}
      selected={selected} targets={targets} locked={!enabled} onPoint={onPoint} motion={motion} rewind={rewind} onMotionEnd={onMotionEnd}
      onDrop={enabled ? (from, to) => {
        setSelection(null);
        if (legalTargets(position, from).includes(to)) onMove?.(from, to);
      } : undefined} />
    <CaptureRow pieces={flipped ? captures.red : captures.black} size={size} height={rowHeight} />
  </View>;
}

export function JieqiRoomBoardView({ board, session, ...props }: Omit<BoardProps, 'position' | 'onMove'> & {
  board: JieqiRoomBoard; session: RoomSession | null;
}) {
  const enabled = session?.myTurn && !session.getSnapshot().aiMode;
  return <PublicBoard {...props} position={board.position} onMove={enabled ? (from, to) => {
    if (session.myTurn && session.getSnapshot().board === board) void session.move(grid(from), grid(to));
  } : undefined} />;
}
