import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Platform, StyleSheet, View } from 'react-native';
import { PIECE_LABEL } from '../constants';
import type { BoardMetrics } from '../layout';
import type { BoardState, GridPoint, Piece } from '../types';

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

const Stone = memo(function Stone({ piece, metrics, from }: {
  piece: Piece; metrics: BoardMetrics; from?: GridPoint;
}) {
  const { x, y, pieceRadius } = metrics;
  const size = pieceRadius * 3;
  const previous = useRef(piece.at);
  const [offset] = useState(() => new Animated.ValueXY());
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = piece.at;
    if (!from || old.col !== from.col || old.row !== from.row) {
      offset.setValue({ x: 0, y: 0 });
      return;
    }
    offset.setValue({ x: x(from.col) - x(piece.at.col), y: y(from.row) - y(piece.at.row) });
    const animation = Animated.timing(offset, {
      toValue: { x: 0, y: 0 }, duration: 220,
      easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [from, offset, piece.at, x, y]);

  return <Animated.View style={{
    position: 'absolute', left: x(piece.at.col) - size / 2, top: y(piece.at.row) - size / 2,
    width: size, height: size, zIndex: from ? 1 : 0, transform: offset.getTranslateTransform(),
  }}>
    <Image source={pieceImages[piece.color][piece.kind]} fadeDuration={0}
      accessible accessibilityLabel={PIECE_LABEL[piece.color][piece.kind]}
      style={{ width: size, height: size }} resizeMode="stretch" />
  </Animated.View>;
});

export function PieceLayer({ metrics, state }: { metrics: BoardMetrics; state: BoardState }) {
  const last = state.lastMove;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {state.pieces.map(piece => <Stone key={piece.id} piece={piece} metrics={metrics}
      from={last && piece.at.col === last.to.col && piece.at.row === last.to.row ? last.from : undefined} />)}
  </View>;
}
