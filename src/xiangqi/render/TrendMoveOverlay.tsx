import { StyleSheet, Text, View } from 'react-native';
import Svg, { G, Path } from 'react-native-svg';
import type { BoardMetrics } from '../layout';
import type { MoveGrade, TrendMove } from '../trendMove';
import type { GridPoint } from '../types';
import { NIGHT_BOARD } from './nightBoard';

export const gradeColors: Record<MoveGrade, string> = {
  官招:'#6DA72A', 优:'#008E8C', 良:'#397CC6', 中:'#747C88', 差:'#D36B10', 错:'#D63737',
};

interface Props {
  metrics: BoardMetrics;
  move: TrendMove;
  landing: GridPoint;
  flipped: boolean;
  darkAppearance: boolean;
}

export function TrendMoveOverlay({metrics, move:{best,grade}, landing, flipped, darkAppearance}: Props) {
  const {cell, width, height, point} = metrics;
  const from = point(best.from), to = point(best.to);
  const dc = best.to.col - best.from.col, dr = best.to.row - best.from.row;
  // For a horse move the first segment passes through the horse's leg.
  const bend = Math.abs(dc * dr) === 2 ? point({
    col:best.from.col + (Math.abs(dc) === 2 ? Math.sign(dc) : 0),
    row:best.from.row + (Math.abs(dr) === 2 ? Math.sign(dr) : 0),
  }) : from;
  const length = Math.hypot(to.x - bend.x, to.y - bend.y);
  const dx = (to.x - bend.x) / length, dy = (to.y - bend.y) / length;
  const base = {x:to.x - dx * cell * 0.31, y:to.y - dy * cell * 0.31};
  const wing = cell * 0.23;
  const green = darkAppearance ? NIGHT_BOARD.prediction : '#279A44';
  const shaft = `M ${from.x} ${from.y} L ${bend.x} ${bend.y} L ${base.x} ${base.y}`;
  const head = `M ${to.x} ${to.y} L ${base.x - dy*wing} ${base.y + dx*wing} L ${base.x + dy*wing} ${base.y - dx*wing} Z`;

  // The landing point is already in screen coordinates. Keep the badge upright
  // in the upper right of the piece regardless of the board orientation.
  const at = point(landing), size = Math.max(14, Math.round(cell * 0.48));
  const left = Math.min(width - size, at.x + cell * 0.35 - size / 2);
  const top = Math.max(0, at.y - cell * 0.35 - size / 2);
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">
    <View accessible accessibilityRole="image" accessibilityLabel={'本招最佳着法 ' + best.name} style={StyleSheet.absoluteFill}>
      <Svg width={width} height={height} aria-hidden>
        <G transform={flipped ? `rotate(180 ${width/2} ${height/2})` : undefined} opacity={0.88}>
          <Path d={shaft} stroke={green} strokeWidth={cell * 0.125} strokeLinecap="round" strokeLinejoin="round" fill="none"/>
          <Path d={head} fill={green}/>
        </G>
      </Svg>
    </View>
    {grade && <View accessible accessibilityRole="image" accessibilityLabel={'本招评级 ' + grade}
      style={[styles.badge, {left, top, width:size, height:size, borderRadius:size/2, backgroundColor:gradeColors[grade]}]}>
      {grade === '官招' ? <Svg width={size * 0.8} height={size * 0.8} viewBox="0 0 24 24" aria-hidden>
        <Path d="M12 1 15 8.4 23 9 16.9 14.2 18.8 22 12 17.7 5.2 22 7.1 14.2 1 9 9 8.4Z" fill="#FFF"/>
      </Svg> : <Text numberOfLines={1} allowFontScaling={false}
        style={[styles.grade, {fontSize:Math.round(size * 0.64), lineHeight:size - 2}]}>{grade}</Text>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  badge: {position:'absolute', alignItems:'center', justifyContent:'center', borderColor:'#FFF', borderWidth:1},
  grade: {color:'#FFF', textAlign:'center', fontWeight:'700', includeFontPadding:false},
});
