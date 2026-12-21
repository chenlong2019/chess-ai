import { memo } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { capturedPieces, opposite, type CapturedPiece, type Move } from '../../modules/jieqi-engine/rules';
import { useAppearance } from '../xiangqi/appearance';
import { getPieceImage } from '../xiangqi/render/PieceLayer';
import { getBackImage } from './backImages';
import { glyph, sideName } from './labels';

function Pieces({ pieces, size, reverse = false, wrap = false }: {
  pieces: readonly CapturedPiece[]; size: number; reverse?: boolean; wrap?: boolean;
}) {
  const palette = useAppearance();
  if (!pieces.length) return null;
  const side = pieces[0].side;
  const names = pieces.map(piece => piece.kind === 'hidden' ? '暗子' : (piece.wasHidden ? '暗' : '明') + glyph[side][piece.kind]);
  // 原图含阴影，实际棋面约占图片宽度的三分之二。
  const imageSize = (size - 2) * 1.5;
  return <View testID={`jieqi-captured-${side}`} accessible
    accessibilityLabel={`${sideName[opposite(side)]}吃到${sideName[side]}棋子 ${pieces.length} 枚，${names.join('、')}`}
    style={[styles.pieces, reverse && styles.reverse, wrap && styles.wrap]}>
    {pieces.map((piece, index) => <View key={index} style={[styles.cell, { width: size, height: size }]}>
      <Image accessible={false} fadeDuration={0}
        source={piece.kind === 'hidden' ? getBackImage(side, palette.darkBoard) : getPieceImage(side, piece.kind, palette.darkBoard)}
        style={{ position: 'absolute', width: imageSize, height: imageSize, opacity: piece.wasHidden ? 0.5 : 1 }} />
    </View>)}
  </View>;
}

// 空行也预留位置，首次吃子和后续吃子都不改变棋盘的点击坐标。
export const CaptureRow = memo(function CaptureRow({ pieces, size, height, top = false }: {
  pieces: readonly CapturedPiece[]; size: number; height: number; top?: boolean;
}) {
  return <View testID={top ? 'jieqi-captures-top' : 'jieqi-captures-bottom'} pointerEvents="none"
    style={[styles.row, { height }]}>
    <Pieces pieces={pieces} size={size} reverse={top} />
  </View>;
});

export function CaptureSummary({ moves }: { moves: readonly Move[] }) {
  const palette = useAppearance();
  const groups = capturedPieces(moves);
  if (!groups.red.length && !groups.black.length) return null;
  return <View testID="jieqi-captures" style={styles.summary}>
    {(['black', 'red'] as const).map(side => {
      const pieces = groups[side];
      if (!pieces.length) return null;
      const player = opposite(side);
      return <View key={side} style={styles.group}>
        <Text style={[styles.count, { color: player === 'red' ? palette.danger : palette.text }]}>
          {sideName[player]}吃 {pieces.length}
        </Text>
        <View style={styles.summaryPieces}><Pieces pieces={pieces} size={26} wrap /></View>
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexShrink: 0, justifyContent: 'center', paddingHorizontal: 4, paddingBottom: 4 },
  pieces: { flexDirection: 'row' },
  wrap: { flexWrap: 'wrap', rowGap: 6 },
  reverse: { flexDirection: 'row-reverse' },
  cell: { alignItems: 'center', justifyContent: 'center' },
  summary: { alignSelf: 'stretch', gap: 8, paddingBottom: 5 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  count: { minWidth: 64, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  summaryPieces: { flex: 1 },
});
