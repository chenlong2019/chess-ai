import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { Animated, Easing, Image, Platform, StyleSheet, View } from 'react-native';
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

export function getPieceImage(color: PieceColor, kind: PieceKind, darkAppearance = false) {
  return (darkAppearance ? darkPieceImages : pieceImages)[color][kind];
}

const Stone = memo(function Stone({ piece, metrics, from, darkAppearance }: {
  piece: Piece; metrics: BoardMetrics; from?: GridPoint; darkAppearance: boolean;
}) {
  const { x, y, pieceRadius } = metrics;
  const size = pieceRadius * 3;
  const { col, row } = piece.at;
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

  const position = { position: 'absolute' as const, left: x(col) - size / 2, top: y(row) - size / 2,
    width: size, height: size };
  const image = <Image source={getPieceImage(piece.color, piece.kind, darkAppearance)} fadeDuration={0}
    accessible accessibilityLabel={PIECE_LABEL[piece.color][piece.kind]}
    style={{ width: size, height: size }} resizeMode="stretch" />;
  if (!motion) return <View style={position}>{image}</View>;
  return <Animated.View style={[position, { zIndex: 1, transform: motion.offset.getTranslateTransform() }]}>
    {image}
  </Animated.View>;
});

export function PieceLayer({ metrics, state, darkAppearance }: {
  metrics: BoardMetrics; state: BoardState; darkAppearance: boolean;
}) {
  const last = state.lastMove;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {state.pieces.map(piece => <Stone key={piece.id} piece={piece} metrics={metrics} darkAppearance={darkAppearance}
      from={last && piece.at.col === last.to.col && piece.at.row === last.to.row ? last.from : undefined} />)}
  </View>;
}
