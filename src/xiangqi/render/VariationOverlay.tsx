import { useMemo } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path } from 'react-native-svg';
import type { BoardMetrics } from '../layout';
import type { VariationLayout } from './variationGeometry';

export type { VariationArrow } from './variationGeometry';

interface Props {
  metrics: BoardMetrics;
  layout: VariationLayout;
  flipped: boolean;
  darkAppearance: boolean;
  onSelect: (lineIndex: number) => void;
}

export function VariationOverlay({ metrics, layout, flipped, darkAppearance, onSelect }: Props) {
  const { width, height, cell } = metrics;
  const { badgeRadius, ringRadius, origins, choices } = layout;
  const green = darkAppearance ? '#34D587' : '#099251';
  const diameter = badgeRadius * 2;
  // Paint the long arrows first, leaving the nearer arrowheads visible on
  // branches where one rook or cannon has several moves along the same rank.
  const paintOrder = useMemo(() => [...choices].sort((a, b) => b.length - a.length), [choices]);

  return <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    <View pointerEvents="none" style={StyleSheet.absoluteFill}><Svg width={width} height={height} style={StyleSheet.absoluteFill}
      accessible={Platform.OS === 'web' ? undefined : false} aria-hidden>
      <G transform={flipped ? `rotate(180 ${width / 2} ${height / 2})` : undefined}>
        {paintOrder.map(({ arrow, shaft, triangle }) => <G key={arrow.lineIndex}>
          <Path d={shaft} stroke={green} strokeWidth={cell * 0.12} strokeLinecap="round" fill="none"/>
          <Path d={triangle} fill={green}/>
        </G>)}
        {origins.map(({ x, y }) => <Circle key={x + ',' + y} cx={x} cy={y} r={ringRadius}
          stroke={green} strokeWidth={Math.max(2, cell * 0.075)} fill="none"/>)}
        {choices.map(({ arrow, badge, ideal }) => Math.hypot(badge.x-ideal.x, badge.y-ideal.y) > badgeRadius &&
          <Line key={arrow.lineIndex} x1={badge.x} y1={badge.y} x2={ideal.x} y2={ideal.y}
            stroke={green} strokeWidth={Math.max(1.5, cell * 0.05)}/>)}
      </G>
    </Svg></View>
    {choices.map(({ arrow, badge, hitSize }) => {
      const cx = flipped ? width-badge.x : badge.x, cy = flipped ? height-badge.y : badge.y;
      // Clamp touch bounds at the rim while keeping the visible badge centered
      // on its computed position, including arrows pointing towards a corner.
      const left = Math.max(0, cx-hitSize/2), right = Math.min(width, cx+hitSize/2);
      const top = Math.max(0, cy-hitSize/2), bottom = Math.min(height, cy+hitSize/2);
      return <Pressable key={arrow.lineIndex} accessibilityRole="button"
        accessibilityLabel={`棋盘走法 ${arrow.number}，${arrow.name}`}
        onPress={() => onSelect(arrow.lineIndex)}
        style={{ position:'absolute', left, top, width:right-left, height:bottom-top }}>
        {({ pressed }) => <View pointerEvents="none" style={[styles.badge, {
          left:cx-left-badgeRadius, top:cy-top-badgeRadius, width:diameter, height:diameter,
          borderRadius:badgeRadius, backgroundColor:pressed ? '#983A05' : '#C94D08',
        }]}>
          <Text allowFontScaling={false} numberOfLines={1} style={[styles.digit, {
            fontSize: arrow.number >= 10 ? 1.12*badgeRadius : Math.max(11, 1.48*badgeRadius), lineHeight:diameter,
          }]}>{arrow.number}</Text>
        </View>}
      </Pressable>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  badge: { position:'absolute', alignItems:'center', justifyContent:'center' },
  digit: { color:'#FFFFFF', fontWeight:'700', textAlign:'center', includeFontPadding:false, fontVariant:['tabular-nums'] },
});
