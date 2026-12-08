import { StyleSheet, Text, View } from 'react-native';
import {
  RIVER_BOTTOM_ROW,
  RIVER_TEXT_LEFT,
  RIVER_TEXT_RIGHT,
  RIVER_TOP_ROW,
} from '../constants';
import type { BoardMetrics } from '../layout';
import { COLORS, FONTS, RATIO } from '../theme';
import { NIGHT_BOARD } from './nightBoard';

interface Props {
  metrics: BoardMetrics;
  darkAppearance: boolean;
}

export function RiverLabels({ metrics, darkAppearance }: Props) {
  const { x, y, cell, width, height } = metrics;
  const riverY = (y(RIVER_TOP_ROW) + y(RIVER_BOTTOM_ROW)) / 2;
  const riverFontSize = cell * RATIO.riverTextSize;
  const textStyle = {
    color: darkAppearance ? NIGHT_BOARD.riverText : COLORS.riverText,
    fontSize: riverFontSize,
    letterSpacing: riverFontSize * 0.22,
  };

  return (
    <View style={[styles.overlay, { width, height }]} pointerEvents="none">
      <View
        style={[
          styles.centered,
          {
            left: x(2) - cell * 1.1,
            top: riverY - cell * 0.45,
            width: cell * 2.2,
            height: cell * 0.9,
          },
        ]}
      >
        <Text
          style={[
            styles.riverText,
            textStyle,
          ]}
        >
          {RIVER_TEXT_LEFT}
        </Text>
      </View>
      <View
        style={[
          styles.centered,
          {
            left: x(6) - cell * 1.1,
            top: riverY - cell * 0.45,
            width: cell * 2.2,
            height: cell * 0.9,
          },
        ]}
      >
        <Text
          style={[
            styles.riverText,
            textStyle,
          ]}
        >
          {RIVER_TEXT_RIGHT}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
  },
  centered: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  riverText: {
    fontFamily: FONTS.calligraphy,
    fontWeight: '600', // 略粗，接近毛笔书法感
    textAlign: 'center',
  },
});
