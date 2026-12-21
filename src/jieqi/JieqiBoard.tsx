import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Image, Platform, Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { FILES, SQUARES, type Board as Position, type Move, type Piece, type Side } from '../../modules/jieqi-engine/rules';
import { createBoardMetrics, pixelToPoint } from '../xiangqi/layout';
import { Board } from '../xiangqi/render/BoardSurface';
import { getPieceImage } from '../xiangqi/render/PieceLayer';
import { pressPosition } from '../xiangqi/render/pressPosition';
import { COLORS } from '../xiangqi/theme';
import type { BoardState } from '../xiangqi/types';
import { getBackImage } from './backImages';
import { glyph, sideName } from './labels';

const points = Array.from({ length: SQUARES }, (_, at) => ({ col: at % FILES, row: Math.floor(at / FILES) }));

const useNativeDriver = Platform.OS !== 'web';

function MovingPiece({ move, piece, size, dark, dx, dy, onFinish }: {
  move: Move; piece: Extract<Piece, { hidden: false }>; size: number; dark: boolean;
  dx: number; dy: number; onFinish: (move: Move) => void;
}) {
  const [travel] = useState(() => new Animated.Value(0));
  const [progress] = useState(() => new Animated.Value(0));
  const [landed, setLanded] = useState(false);
  const [ready, setReady] = useState(false);
  // 明子落稳、暗子翻完才通知对局播放特效，避免依赖固定延时猜测动画是否结束。
  useEffect(() => {
    const slide = Animated.timing(travel, {
      toValue: 1, duration: 220, easing: move.revealed ? Easing.inOut(Easing.quad) : Easing.out(Easing.cubic), useNativeDriver,
    });
    slide.start(({ finished }) => {
      if (!finished) return;
      if (move.revealed) setLanded(true);
      else onFinish(move);
    });
    return () => slide.stop();
  }, [travel, move, onFinish]);
  useEffect(() => {
    if (!landed || !ready) return;
    const flip = Animated.timing(progress, { toValue: 1, duration: 300, useNativeDriver });
    flip.start(({ finished }) => { if (finished) onFinish(move); });
    return () => flip.stop();
  }, [landed, move, onFinish, progress, ready]);
  const offset = (distance: number) => travel.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] });
  const scale = (front: boolean) => progress.interpolate({
    inputRange: [0, 0.48, 0.52, 1], outputRange: front ? [0, 0, 0.08, 1] : [1, 0.08, 0, 0],
  });
  const target = move.captured;
  return <>
    {!landed && target && <Image testID="jieqi-capture-target" fadeDuration={0} style={styles.image}
      source={target.wasHidden ? getBackImage(target.side, dark) : getPieceImage(target.side, target.kind, dark)} />}
    <Animated.View testID={move.revealed ? 'jieqi-reveal' : 'jieqi-slide'} style={{ width: size, height: size,
      transform: [{ translateX: offset(dx) }, { translateY: offset(dy) }] }}>
      {move.revealed && <Animated.Image source={getBackImage(piece.side, dark)} fadeDuration={0}
        style={[styles.image, { transform: [{ scaleX: scale(false) }] }]} />}
      <Animated.Image source={getPieceImage(piece.side, piece.kind, dark)} fadeDuration={0}
        onLoadEnd={move.revealed ? () => setReady(true) : undefined}
        style={[styles.image, move.revealed && { transform: [{ scaleX: scale(true) }] }]} />
    </Animated.View>
  </>;
}

/** 复盘退一步时先盖回暗子，再从落点回到原位。被吃子由回退后的棋盘绘制。 */
function ReturningPiece({ move, size, dark, dx, dy, onFinish }: {
  move: Move; size: number; dark: boolean; dx: number; dy: number; onFinish: (move: Move) => void;
}) {
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: 1, duration: move.revealed ? 440 : 220, easing: Easing.inOut(Easing.quad), useNativeDriver,
    });
    animation.start(({ finished }) => { if (finished) onFinish(move); });
    return () => animation.stop();
  }, [move, onFinish, progress]);
  const offset = (distance: number) => progress.interpolate({
    inputRange: move.revealed ? [0, 0.42, 1] : [0, 1], outputRange: move.revealed ? [distance, distance, 0] : [distance, 0],
  });
  const scale = (front: boolean) => progress.interpolate({
    inputRange: [0, 0.2, 0.22, 0.42, 1], outputRange: front ? [1, 0.08, 0, 0, 0] : [0, 0, 0.08, 1, 1],
  });
  return <Animated.View testID="jieqi-rewind" style={{ width: size, height: size,
    transform: [{ translateX: offset(dx) }, { translateY: offset(dy) }] }}>
    <Animated.Image source={getPieceImage(move.side, move.revealed ?? move.kind, dark)} fadeDuration={0}
      style={[styles.image, move.revealed && { transform: [{ scaleX: scale(true) }] }]} />
    {move.revealed && <Animated.Image source={getBackImage(move.side, dark)} fadeDuration={0}
      style={[styles.image, { transform: [{ scaleX: scale(false) }] }]} />}
  </Animated.View>;
}

type Props = {
  board: Position; turn: Side; moves: readonly Move[]; selected: number | null; targets: number[];
  size: number; flipped: boolean; dark: boolean; locked: boolean; onPoint: (at: number) => void;
  motion: Move | null; rewind?: Move | null; onMotionEnd: (move: Move) => void;
  onDrop?: (from: number, to: number) => void;
};

export function JieqiBoard({ board, turn, moves, selected, targets, size, flipped, dark, locked, motion, rewind, onMotionEnd, onPoint, onDrop }: Props) {
  const metrics = useMemo(() => createBoardMetrics(size), [size]);
  const { cell, pieceRadius, point } = metrics;
  const imageSize = pieceRadius * 3;
  const last = moves.at(-1);
  const positionAt = (at: number) => point(points[flipped ? SQUARES - 1 - at : at]);
  const origin = motion && positionAt(motion.from);
  const returning = rewind && positionAt(rewind.to);
  // Native locationX/Y must be relative to the board, not a child square. Web uses client coordinates.
  const boardTouches = !!onDrop && !locked;
  const surface = useMemo(() => ({ board, flipped, locked, size }), [board, flipped, locked, size]);
  type Touch = { at: number; x: number; y: number; surface: typeof surface; moved: boolean };
  const touch = useRef<Touch | null>(null);
  const [drag, setDrag] = useState<Touch | null>(null);
  const [offset] = useState(() => new Animated.ValueXY());
  const dragged = drag?.surface === surface ? drag.at : null;
  const floating = dragged === null ? null : board[dragged];
  function resetDrag() { touch.current = null; setDrag(null); }
  function hit(x: number, y: number) {
    const cell = pixelToPoint(metrics, x, y);
    if (!cell) return null;
    const at = cell.row * FILES + cell.col;
    return flipped ? SQUARES - 1 - at : at;
  }
  function begin(event: GestureResponderEvent) {
    if (event.nativeEvent.touches.length > 1) return resetDrag();
    if (Platform.OS === 'web' && (event.nativeEvent as unknown as Event).type === 'mousedown') event.preventDefault();
    const { x, y } = pressPosition(event, size, metrics.height);
    const at = hit(x, y);
    touch.current = at === null ? null : { at, x, y, surface, moved: false };
  }
  function update(event: GestureResponderEvent, release: boolean) {
    const start = touch.current;
    if (!start || start.surface !== surface || locked || event.nativeEvent.touches.length > 1) return resetDrag();
    const { x, y } = pressPosition(event, size, metrics.height);
    if (Math.hypot(x - start.x, y - start.y) > Math.max(6, cell * 0.18)) start.moved = true;
    const mine = board[start.at]?.side === turn;
    if (!release) {
      if (start.moved && mine) {
        offset.setValue({ x, y });
        setDrag(start);
      }
      return;
    }
    resetDrag();
    const to = hit(x, y);
    if (to === null) return;
    if (!start.moved) onPoint(to);
    else if (mine && to !== start.at) onDrop?.(start.at, to);
  }
  // 共用绘图层只画静止的明子，避免落子时两层重复移动。
  const pieces = useMemo(() => board.flatMap((piece, at) => !piece || piece.hidden || at === motion?.to || at === rewind?.from || at === dragged ? [] : [
    { id: String(at), color: piece.side, kind: piece.kind, at: points[at] },
  ]), [board, motion, rewind, dragged]);
  const state = useMemo<BoardState>(() => ({
    turn, pieces, selected: selected == null ? null : points[selected],
    // 只在空位画落点，点按和读屏仍使用包含吃子的完整走法。
    legalTargets: targets.filter(at => !board[at]).map(at => points[at]),
    lastMove: last && { from: points[last.from], to: points[last.to] },
  }), [turn, pieces, selected, targets, board, last]);
  return <View testID="jieqi-board" style={[styles.board, { width: size, height: metrics.height,
    ...(onDrop && Platform.OS === 'web' && { touchAction: 'none' }) }, !dark && styles.light]}
    pointerEvents={boardTouches && Platform.OS !== 'web' ? 'box-only' : 'auto'}
    onStartShouldSetResponderCapture={() => boardTouches}
    onResponderGrant={begin} onResponderMove={event => update(event, false)} onResponderRelease={event => update(event, true)}
    onResponderStart={event => { if (event.nativeEvent.touches.length > 1) resetDrag(); }}
    onResponderTerminationRequest={() => false} onResponderTerminate={resetDrag}>
    <View pointerEvents="none" aria-hidden>
      <Board state={state} maxWidth={size} flipped={flipped} darkAppearance={dark} />
    </View>
    {board.map((piece, at) => {
      const { x, y } = positionAt(at);
      const moving = at === motion?.to || at === rewind?.from;
      const chosen = selected === at;
      const target = targets.includes(at);
      const label = piece ? sideName[piece.side] + (piece.hidden ? `暗子，${glyph[piece.side][piece.origin]}位` : glyph[piece.side][piece.kind]) : '空位';
      const focusable = !locked && (target || piece?.side === turn);
      return <Pressable key={at} testID={`jieqi-at-${at}`} accessible={focusable} focusable={focusable} accessibilityRole="button"
        accessibilityLabel={`${String.fromCharCode(65 + at % FILES)}${9 - Math.floor(at / FILES)}，${label}${target ? piece ? '，可吃' : '，可走' : ''}`}
        accessibilityState={{ selected: chosen, disabled: locked }} disabled={locked} onPress={event => {
          if (!onDrop || Platform.OS !== 'web' || !(event.nativeEvent as unknown as MouseEvent).detail) onPoint(at);
        }}
        style={[styles.square, { left: x - cell / 2, top: y - cell / 2, width: cell, height: cell,
          zIndex: moving ? 2 : chosen ? 1 : 0 }]}>
        <View pointerEvents="none" aria-hidden style={styles.square}>
          {rewind && returning && at === rewind.from ? <ReturningPiece key={moves.length} move={rewind} size={imageSize}
            dark={dark} dx={returning.x - x} dy={returning.y - y} onFinish={onMotionEnd} />
            : piece?.hidden && at !== dragged ? <Image source={getBackImage(piece.side, dark, chosen)} fadeDuration={0}
            style={{ width: imageSize, height: imageSize }} />
            : piece && !piece.hidden && moving && origin && <MovingPiece key={moves.length} move={motion} piece={piece} size={imageSize}
              dark={dark} dx={origin.x - x} dy={origin.y - y} onFinish={onMotionEnd} />}
        </View>
      </Pressable>;
    })}
    {floating && <Animated.Image testID="jieqi-drag-piece" pointerEvents="none" accessible={false} fadeDuration={0}
      source={floating.hidden ? getBackImage(floating.side, dark) : getPieceImage(floating.side, floating.kind, dark)}
      style={{ position: 'absolute', zIndex: 3, width: imageSize, height: imageSize, left: -imageSize / 2,
        top: -imageSize / 2, transform: offset.getTranslateTransform() }} />}
  </View>;
}

const styles = StyleSheet.create({
  board: { alignSelf: 'center', flexShrink: 0, userSelect: 'none' },
  light: { backgroundColor: COLORS.board, boxShadow: '0px 8px 14px rgba(74, 74, 68, 0.22)' },
  square: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  image: { position: 'absolute', width: '100%', height: '100%' },
});
