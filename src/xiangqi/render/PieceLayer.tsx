import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native';
import { PIECE_LABEL } from '../constants';
import type { BoardMetrics } from '../layout';
import type { BoardState, GridPoint, Piece, PieceColor, PieceKind } from '../types';

export const pieceImages = {
  red: {
    king: require('../../../assets/xiangqi/red-king.png'),
    advisor: require('../../../assets/xiangqi/red-advisor.png'),
    elephant: require('../../../assets/xiangqi/red-elephant.png'),
    horse: require('../../../assets/xiangqi/red-horse.png'),
    rook: require('../../../assets/xiangqi/red-rook.png'),
    cannon: require('../../../assets/xiangqi/red-cannon.png'),
    pawn: require('../../../assets/xiangqi/red-pawn.png'),
  },
  black: {
    king: require('../../../assets/xiangqi/black-king.png'),
    advisor: require('../../../assets/xiangqi/black-advisor.png'),
    elephant: require('../../../assets/xiangqi/black-elephant.png'),
    horse: require('../../../assets/xiangqi/black-horse.png'),
    rook: require('../../../assets/xiangqi/black-rook.png'),
    cannon: require('../../../assets/xiangqi/black-cannon.png'),
    pawn: require('../../../assets/xiangqi/black-pawn.png'),
  },
};

const darkPieceImages: typeof pieceImages = {
  red: {
    king: require('../../../assets/xiangqi/dark/red-king.png'),
    advisor: require('../../../assets/xiangqi/dark/red-advisor.png'),
    elephant: require('../../../assets/xiangqi/dark/red-elephant.png'),
    horse: require('../../../assets/xiangqi/dark/red-horse.png'),
    rook: require('../../../assets/xiangqi/dark/red-rook.png'),
    cannon: require('../../../assets/xiangqi/dark/red-cannon.png'),
    pawn: require('../../../assets/xiangqi/dark/red-pawn.png'),
  },
  black: {
    king: require('../../../assets/xiangqi/dark/black-king.png'),
    advisor: require('../../../assets/xiangqi/dark/black-advisor.png'),
    elephant: require('../../../assets/xiangqi/dark/black-elephant.png'),
    horse: require('../../../assets/xiangqi/dark/black-horse.png'),
    rook: require('../../../assets/xiangqi/dark/black-rook.png'),
    cannon: require('../../../assets/xiangqi/dark/black-cannon.png'),
    pawn: require('../../../assets/xiangqi/dark/black-pawn.png'),
  },
};

const raisedPieceImages: typeof pieceImages = {
  red: {
    king: require('../../../assets/xiangqi/raised/red-king.png'),
    advisor: require('../../../assets/xiangqi/raised/red-advisor.png'),
    elephant: require('../../../assets/xiangqi/raised/red-elephant.png'),
    horse: require('../../../assets/xiangqi/raised/red-horse.png'),
    rook: require('../../../assets/xiangqi/raised/red-rook.png'),
    cannon: require('../../../assets/xiangqi/raised/red-cannon.png'),
    pawn: require('../../../assets/xiangqi/raised/red-pawn.png'),
  },
  black: {
    king: require('../../../assets/xiangqi/raised/black-king.png'),
    advisor: require('../../../assets/xiangqi/raised/black-advisor.png'),
    elephant: require('../../../assets/xiangqi/raised/black-elephant.png'),
    horse: require('../../../assets/xiangqi/raised/black-horse.png'),
    rook: require('../../../assets/xiangqi/raised/black-rook.png'),
    cannon: require('../../../assets/xiangqi/raised/black-cannon.png'),
    pawn: require('../../../assets/xiangqi/raised/black-pawn.png'),
  },
};

const gptPieceImages: typeof pieceImages = {
  red: {
    king: require('../../../assets/chess-gpt/red-king.png'),
    advisor: require('../../../assets/chess-gpt/red-advisor.png'),
    elephant: require('../../../assets/chess-gpt/red-elephant.png'),
    horse: require('../../../assets/chess-gpt/red-horse.png'),
    rook: require('../../../assets/chess-gpt/red-rook.png'),
    cannon: require('../../../assets/chess-gpt/red-cannon.png'),
    pawn: require('../../../assets/chess-gpt/red-pawn.png'),
  },
  black: {
    king: require('../../../assets/chess-gpt/black-king.png'),
    advisor: require('../../../assets/chess-gpt/black-advisor.png'),
    elephant: require('../../../assets/chess-gpt/black-elephant.png'),
    horse: require('../../../assets/chess-gpt/black-horse.png'),
    rook: require('../../../assets/chess-gpt/black-rook.png'),
    cannon: require('../../../assets/chess-gpt/black-cannon.png'),
    pawn: require('../../../assets/chess-gpt/black-pawn.png'),
  },
};

const selectedGptPieceImages: typeof pieceImages = {
  red: {
    king: require('../../../assets/chess-gpt/red-king-selected.png'),
    advisor: require('../../../assets/chess-gpt/red-advisor-selected.png'),
    elephant: require('../../../assets/chess-gpt/red-elephant-selected.png'),
    horse: require('../../../assets/chess-gpt/red-horse-selected.png'),
    rook: require('../../../assets/chess-gpt/red-rook-selected.png'),
    cannon: require('../../../assets/chess-gpt/red-cannon-selected.png'),
    pawn: require('../../../assets/chess-gpt/red-pawn-selected.png'),
  },
  black: {
    king: require('../../../assets/chess-gpt/black-king-selected.png'),
    advisor: require('../../../assets/chess-gpt/black-advisor-selected.png'),
    elephant: require('../../../assets/chess-gpt/black-elephant-selected.png'),
    horse: require('../../../assets/chess-gpt/black-horse-selected.png'),
    rook: require('../../../assets/chess-gpt/black-rook-selected.png'),
    cannon: require('../../../assets/chess-gpt/black-cannon-selected.png'),
    pawn: require('../../../assets/chess-gpt/black-pawn-selected.png'),
  },
};

const lightPieceImages = { classic: pieceImages, raised: raisedPieceImages, gpt: gptPieceImages };
export type LightPieceStyle = keyof typeof lightPieceImages;
export const DEFAULT_LIGHT_PIECE_STYLE: LightPieceStyle = 'gpt';

export function getPieceImage(
  color: PieceColor, kind: PieceKind, darkAppearance = false,
  lightStyle: LightPieceStyle = DEFAULT_LIGHT_PIECE_STYLE, selected = false,
) {
  if (darkAppearance) return darkPieceImages[color][kind];
  const images = selected && lightStyle === 'gpt' ? selectedGptPieceImages : lightPieceImages[lightStyle];
  return images[color][kind];
}

const Stone = memo(function Stone({ piece, metrics, from, darkAppearance, selected }: {
  piece: Piece; metrics: BoardMetrics; from?: GridPoint; darkAppearance: boolean; selected: boolean;
}) {
  const { x, y, pieceRadius } = metrics;
  const size = pieceRadius * 3;
  const { col, row } = piece.at;
  const lifted = selected && !darkAppearance;
  // Fetch the raised sprite on the first selection. Keep the normal stone
  // visible until the image is decoded, even on a slow connection.
  const [raisedReady, setRaisedReady] = useState(Platform.OS !== 'web');
  const showLift = lifted && raisedReady;
  const [lift] = useState(() => new Animated.Value(showLift ? 1 : 0));
  const fromCol = from?.col, fromRow = from?.row;
  const previous = useRef(piece.at);
  // A stopped native animation can report its last offset after an undo.
  // Only the current move owns a transform. Resting pieces use the board coordinates directly.
  const motion = useMemo(() => {
    if (fromCol === undefined || fromRow === undefined) return null;
    return {
      fromCol, fromRow, offset: new Animated.ValueXY(),
      start: { x: x(fromCol) - x(col), y: y(fromRow) - y(row) },
    };
  }, [fromCol, fromRow, col, row, x, y]);

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { col, row };
    if (!motion || old.col !== motion.fromCol || old.row !== motion.fromRow) return;
    motion.offset.setValue(motion.start);
    const animation = Animated.timing(motion.offset, {
      toValue: { x: 0, y: 0 }, duration: 220,
      easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [motion, col, row]);

  useLayoutEffect(() => {
    const animation = Animated.timing(lift, {
      toValue: showLift ? 1 : 0, duration: 180,
      easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [lift, showLift]);

  // The selected image includes the lift. Keep the same bounds and movement origin.
  const position = { position: 'absolute' as const, left: x(col) - size / 2, top: y(row) - size / 2,
    width: size, height: size, zIndex: lifted ? 2 : motion ? 1 : undefined };
  const shift = size * (18 / 216);
  const normal = getPieceImage(piece.color, piece.kind, darkAppearance);
  const selectedImage = getPieceImage(piece.color, piece.kind, false, DEFAULT_LIGHT_PIECE_STYLE, true);
  const image = <Animated.Image source={normal} fadeDuration={0}
    accessible accessibilityLabel={PIECE_LABEL[piece.color][piece.kind]}
    style={{ width: size, height: size, opacity: lift.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }}
    resizeMode="stretch" />;
  const raised = (lifted || raisedReady) && <Animated.Image source={selectedImage} fadeDuration={0}
    onLoad={raisedReady ? undefined : () => setRaisedReady(true)}
    style={{ position: 'absolute', left: 0, top: 0, width: size, height: size,
      opacity: lift, transform: [{ translateY: lift.interpolate({ inputRange: [0, 1], outputRange: [shift, 0] }) }] }}
    resizeMode="stretch" />;
  if (!motion) return <View style={position}>{image}{!darkAppearance && raised}</View>;
  return <Animated.View style={[position, { transform: motion.offset.getTranslateTransform() }]}>
    {image}
    {!darkAppearance && raised}
  </Animated.View>;
});

export function PieceLayer({ metrics, state, darkAppearance }: {
  metrics: BoardMetrics; state: BoardState; darkAppearance: boolean;
}) {
  const { lastMove: last, selected } = state;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {state.pieces.map(piece => <Stone key={piece.id} piece={piece} metrics={metrics} darkAppearance={darkAppearance}
      selected={selected !== null && piece.at.col === selected.col && piece.at.row === selected.row}
      from={last && piece.at.col === last.to.col && piece.at.row === last.to.row ? last.from : undefined} />)}
  </View>;
}
