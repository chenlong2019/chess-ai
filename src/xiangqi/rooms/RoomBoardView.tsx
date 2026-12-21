import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { createBoardMetrics, pixelToPoint } from '../layout';
import { Board } from '../render/BoardSurface';
import { getPieceImage } from '../render/PieceLayer';
import { pressPosition } from '../render/pressPosition';
import { samePoint } from '../studyInput';
import type { GridPoint, Piece } from '../types';
import { legalTargets, type RoomBoard } from './board';
import type { RoomSession, RoomSnapshot } from './session';
import { boardStateOf } from './useRoom';

type Gesture = { x: number; y: number; piece?: Piece; moved: boolean };

/** The overlay owns both tap and drag. Dropping a piece never synthesizes a second tap. */
export function RoomBoardView({ board, lastMove, session, width, flipped, dark, enabled }: {
  board: RoomBoard; lastMove: RoomSnapshot['lastMove']; session: RoomSession | null; width: number; flipped: boolean; dark: boolean; enabled: boolean;
}) {
  const metrics = useMemo(() => createBoardMetrics(width), [width]);
  const gesture = useRef<Gesture | null>(null);
  const [position] = useState(() => new Animated.ValueXY());
  const surface = useMemo(() => ({ enabled, board, width, flipped }), [enabled, board, width, flipped]);
  const [selection, select] = useState<{ surface: typeof surface; at: GridPoint; drag?: Piece } | null>(null);
  const pick = selection?.surface === surface ? selection.at : null;
  const drag = pick && selection?.drag;
  const targets = useMemo(() => pick ? legalTargets(board, pick) : [], [board, pick]);
  const state = boardStateOf(board, lastMove, pick, targets);
  if (drag && enabled) state.pieces = board.pieces.filter(p => p !== drag);
  const size = metrics.pieceRadius * 3.3;
  const rotate = (p: GridPoint) => flipped ? { col: 8 - p.col, row: 9 - p.row } : p;
  const pieces = board.pieces.filter(p => p.color === board.turn);
  const actionable = [...pieces.map(p => p.at), ...targets].map(rotate);

  function reset() {
    gesture.current = null;
    select(null);
  }
  // A pause, rotation, new move or handover to AI invalidates the touch in progress.
  useLayoutEffect(() => { gesture.current = null; }, [surface]);

  function hit(x: number, y: number, options: GridPoint[]) {
    const at = pixelToPoint(metrics, x, y, options);
    return at && rotate(at);
  }

  function begin(event: GestureResponderEvent) {
    if (!enabled || event.nativeEvent.touches.length > 1) return reset();
    // Native text selection can take over the next drag after a drop outside the board.
    if (Platform.OS === 'web' && (event.nativeEvent as unknown as Event).type === 'mousedown') event.preventDefault();
    const { x, y } = pressPosition(event, width, metrics.height);
    const at = hit(x, y, actionable);
    const piece = at ? pieces.find(item => samePoint(item.at, at)) : undefined;
    gesture.current = { x, y, piece, moved: false };
  }

  function update(event: GestureResponderEvent, release: boolean) {
    const start = gesture.current;
    if (!start || !enabled || !session?.myTurn || session.getSnapshot().board !== board ||
        event.nativeEvent.touches.length > 1) return reset();
    const { x, y } = pressPosition(event, width, metrics.height);
    if (Math.hypot(x - start.x, y - start.y) > Math.max(6, metrics.cell * 0.18)) start.moved = true;
    if (!release) {
      if (start.moved && start.piece) {
        position.setValue({ x, y });
        if (!drag) select({ surface, at: start.piece.at, drag: start.piece });
      }
      return;
    }
    gesture.current = null;
    if (start.moved) {
      reset();
      if (!start.piece) return;
      const from = start.piece.at;
      const legal = legalTargets(board, from);
      const to = hit(x, y, legal.map(rotate));
      if (to && legal.some(point => samePoint(point, to))) void session.move(from, to);
      return;
    }
    const at = hit(x, y, actionable);
    if (at && pick && targets.some(point => samePoint(point, at))) {
      void session.move(pick, at);
      select(null);
    } else {
      select(at && (!pick || !samePoint(pick, at)) && pieces.some(p => samePoint(p.at, at)) ? { surface, at } : null);
    }
  }

  return <View style={{ width, height: metrics.height, ...(Platform.OS === 'web' && { userSelect: 'none' }) }}>
    <Board state={state} maxWidth={width} darkAppearance={dark} flipped={flipped} showTargets/>
    {enabled && drag && <Animated.Image pointerEvents="none" accessible={false} testID="room-drag-piece"
      source={getPieceImage(drag.color, drag.kind, dark)} fadeDuration={0}
      style={{ position: 'absolute', left: -size / 2, top: -size / 2, width: size, height: size,
        transform: position.getTranslateTransform() }}/>}
    {enabled && <View testID="room-board-input" style={{ ...StyleSheet.absoluteFill, ...(Platform.OS === 'web' && { touchAction: 'none', userSelect: 'none' }) }}
      onStartShouldSetResponder={() => true} onResponderGrant={begin}
      onResponderStart={event => { if (event.nativeEvent.touches.length > 1) reset(); }}
      onResponderMove={event => update(event, false)} onResponderRelease={event => update(event, true)}
      onResponderTerminationRequest={() => false} onResponderTerminate={reset}/>}
  </View>;
}
