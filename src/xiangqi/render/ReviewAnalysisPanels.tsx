import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type GestureResponderEvent, type KeyDownEvent } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';
import { useAppearance } from '../appearance';
import { cppMateThreshold } from '../ponder';
import type { ReviewAnalysisResult } from '../reviewAnalysis';
import { COLORS } from '../theme';
import { trendLines } from './trendLines';
import { pressPosition } from './pressPosition';

function scoreText(point: ReviewAnalysisResult) {
  if (point.terminal) return point.redScore === 0 ? '和棋' : point.terminal;
  const score = point.redScore;
  if (score === null) return point.forced ? '唯一合法着' : '暂无评分';
  if (Math.abs(score) >= cppMateThreshold) return score > 0 ? '红方必胜' : '黑方必胜';
  if (score === 0) return point.proven ? '和棋' : '均势 0 分';
  return (score > 0 ? '红优' : '黑优') + ' ' + Math.abs(score) + ' 分';
}

type TrendPoints = readonly (ReviewAnalysisResult | undefined)[];

function scaleFor(points: TrendPoints) {
  // A forced win has a sentinel score. Place it at the edge without flattening
  // the centipawn changes from the rest of the game.
  const peak = points.reduce((max, p) => p?.redScore != null && Math.abs(p.redScore) < cppMateThreshold
    ? Math.max(max, Math.abs(p.redScore)) : max, 100);
  const unit = 10 ** Math.floor(Math.log10(peak));
  return Math.ceil(peak / unit) * unit;
}

const chartInset = 8;

interface RefreshProps {
  refreshing: boolean;
  onReanalyze: () => void;
}

function RefreshButton({refreshing,onReanalyze}: RefreshProps) {
  const colors = useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel="重新分析" accessibilityHint="仅重新分析当前一步"
    accessibilityState={{disabled:refreshing,busy:refreshing}} disabled={refreshing} onPress={onReanalyze}
    style={({pressed}) => [styles.refreshButton, pressed && styles.pressed]}>
    <Text style={[styles.actionText,{color:refreshing ? colors.secondaryText : colors.accent}]}>
      {refreshing ? '重算中…' : '重新分析'}
    </Text>
  </Pressable>;
}

function SearchError({error, onRetry}: {error: string; onRetry?: () => void}) {
  const colors = useAppearance();
  return <View style={styles.row}>
    <Text accessibilityLiveRegion="polite" style={[styles.caption, {color: colors.danger}]}>{error}</Text>
    {onRetry && <Pressable accessibilityRole="button" onPress={onRetry} style={({pressed}) =>
      [styles.playButton, {backgroundColor: colors.tint}, pressed && styles.pressed]}>
      <Text style={[styles.actionText, {color: colors.accent}]}>重试</Text>
    </Pressable>}
  </View>;
}

interface TrendProps extends RefreshProps {
  height: number;
  points: TrendPoints;
  cursor: number;
  length: number;
  onSelect: (ply: number) => void;
  error?: string;
  onRetry?: () => void;
}

export function TrendPanel({height, points, cursor, length, onSelect, error, onRetry, refreshing, onReanalyze}: TrendProps) {
  const colors = useAppearance();
  const red = colors.dark ? colors.danger : COLORS.red;
  const [width, setWidth] = useState(0);
  const limit = useMemo(() => scaleFor(points), [points]);
  const plotLeft = (String(limit).length + 1) * 8 + 12;
  const plotWidth = Math.max(1, width - plotLeft - chartInset);
  const {xAt, yAt, paths} = useMemo(() => {
    const xAt = (ply: number) => plotLeft + (length ? ply / length : 0.5) * plotWidth;
    const yAt = (score: number) => chartInset + (1 - Math.max(-1, Math.min(1, score / limit))) * (height / 2 - chartInset);
    const runs = trendLines(points.map(p => p?.redScore == null ? null : {x: xAt(p.ply), y: yAt(p.redScore)}), yAt(0));
    const paths = runs.map(({side, points: run}) => {
      const path = run.map(({x,y}, i) => (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1)).join(' ');
      const area = path + ' L' + run[run.length - 1].x + ',' + yAt(0) + ' L' + run[0].x + ',' + yAt(0) + ' Z';
      return {path, area, side, single: run.length === 1 ? run[0] : null};
    });
    return {xAt, yAt, paths};
  }, [points, plotLeft, plotWidth, limit, length, height]);
  const colorFor = (score: number) => score > 0 ? red : score < 0 ? colors.text : colors.secondaryText;
  const current = points[cursor];
  const label = cursor === 0 ? '起始局面' : '第 ' + cursor + ' 手';
  const status = current ? scoreText(current) : error ? '暂无评分' : '分析中…';
  const cursorX = xAt(cursor);

  function selectAt(event: GestureResponderEvent) {
    const { x } = pressPosition(event, width, height);
    if (Number.isFinite(x)) onSelect(Math.round(Math.max(0, Math.min(1, (x - plotLeft) / plotWidth)) * length));
  }
  function selectWithKey(event: KeyDownEvent) {
    const key = event.nativeEvent.key;
    const values: Record<string, number> = {ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: length};
    if (Object.hasOwn(values, key)) {
      event.preventDefault();
      onSelect(Math.max(0, Math.min(length, values[key])));
    }
  }
  return <View style={[styles.panel, {backgroundColor: colors.surface}]}>
    <View style={styles.row}>
      <Text style={[styles.value, {color: colorFor(current?.redScore ?? 0)}]}>{status}</Text>
      <RefreshButton refreshing={refreshing} onReanalyze={onReanalyze}/>
    </View>
    <Pressable accessible accessibilityRole="adjustable" accessibilityLabel="局势图手数"
        accessibilityValue={{min: 0, max: length, now: cursor, text: label + '，' + status}}
        aria-valuemin={0} aria-valuemax={length} aria-valuenow={cursor} aria-valuetext={label + '，' + status}
        accessibilityHint="选择手数查看棋盘" accessibilityActions={[{name: 'increment'}, {name: 'decrement'}]}
        onAccessibilityAction={({nativeEvent}) => {
          if (nativeEvent.actionName === 'increment') onSelect(Math.min(length, cursor + 1));
          if (nativeEvent.actionName === 'decrement') onSelect(Math.max(0, cursor - 1));
        }} onKeyDown={selectWithKey} onLayout={e => setWidth(e.nativeEvent.layout.width)} onPress={selectAt} style={{height}}>
        {width > plotLeft + chartInset && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width={width} height={height} accessible={Platform.OS === 'web' ? undefined : false} aria-hidden>
            {[limit, limit / 2, 0, -limit / 2, -limit].map(tick => <G key={tick}>
              <Line x1={plotLeft} x2={width - chartInset} y1={yAt(tick)} y2={yAt(tick)}
                stroke={tick ? colors.separator : colors.secondaryText} strokeOpacity={tick ? 0.55 : 0.8}/>
              <SvgText x={plotLeft - 7} y={yAt(tick) + 4} textAnchor="end" fontSize={12} fill={colorFor(tick)}>
                {tick > 0 ? '+' + tick : String(tick)}
              </SvgText>
            </G>)}
            {paths.map(({path, area, single, side}, i) => single ? <Circle key={i} cx={single.x} cy={single.y} r={2.5} fill={colorFor(side)}/> :
              <G key={i}><Path d={area} fill={colorFor(side)} fillOpacity={0.09}/>
                <Path d={path} fill="none" stroke={colorFor(side)} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round"/>
              </G>)}
            <Line x1={cursorX} x2={cursorX} y1={chartInset} y2={height - chartInset} stroke={colors.secondaryText} strokeDasharray="3 3"/>
            {current?.redScore != null && <Circle cx={cursorX} cy={yAt(current.redScore)} r={4.5} fill={colorFor(current.redScore)} stroke={colors.surface} strokeWidth={2}/>}
          </Svg>
        </View>}
    </Pressable>
    {!!error && <SearchError error={error} onRetry={onRetry}/>}
  </View>;
}

interface AnalysisProps extends RefreshProps {
  result?: ReviewAnalysisResult | null;
  turn: 'red' | 'black';
  busy: boolean;
  error?: string;
  onRetry?: () => void;
  onPlayMove?: () => void;
}

export function SelfAnalysisPanel({result, turn, busy, error, onPlayMove, onRetry, refreshing, onReanalyze}: AnalysisProps) {
  const colors = useAppearance();
  const red = colors.dark ? colors.danger : COLORS.red;
  const move = result?.move;
  const reply = result?.reply;
  return <View style={[styles.panel, {backgroundColor: colors.surface}]}>
    <View style={styles.row}>
      <Text style={[styles.value, {color: (result?.redScore ?? 0) > 0 ? red : colors.text}]}>
        {result ? scoreText(result) : busy ? '分析中…' : '暂无评分'}
      </Text>
      <RefreshButton refreshing={refreshing} onReanalyze={onReanalyze}/>
    </View>
    {move && <View style={styles.predictionRow}>
      <View style={styles.predictionColumn}>
        <Text style={[styles.caption,{color:colors.dark?'#55da93':'#106d3c'}]}>{turn==='red'?'红方首着':'黑方首着'}</Text>
        {onPlayMove ? <Pressable accessibilityRole="button" accessibilityLabel={'试走推荐着 ' + move.name} onPress={onPlayMove}
          style={({pressed}) => [styles.playButton, {backgroundColor: colors.tint}, pressed && styles.pressed]}>
          <Text style={[styles.actionText, {color: colors.accent}]}>{'试走 ' + move.name}</Text>
        </Pressable> : <Text style={[styles.actionText, {color: colors.text}]}>{move.name}</Text>}
      </View>
      <View style={styles.predictionColumn}>
        <Text style={[styles.caption,{color:colors.dark?'#74c6ff':'#1b60a4'}]}>{turn==='red'?'黑方应着':'红方应着'}</Text>
        <Text accessibilityLiveRegion="polite" style={[styles.actionText,{color:colors.text}]}>
          {!reply ? '计算中…' : 'move' in reply ? reply.move.name : 'terminal' in reply ? reply.terminal : reply.error}
        </Text>
      </View>
    </View>}
    {!!error && <SearchError error={error} onRetry={onRetry}/>}
  </View>;
}

const styles = StyleSheet.create({
  panel: {borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4},
  row: {minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  value: {fontSize: 17, fontWeight: '600', flexShrink: 1, fontVariant: ['tabular-nums']},
  caption: {fontSize: 13, flexShrink: 1},
  actionText: {fontSize: 15, fontWeight: '600'},
  refreshButton: {minHeight:44, minWidth:64, alignItems:'center', justifyContent:'center'},
  predictionRow: {flexDirection:'row', gap:12, paddingBottom:4},
  predictionColumn: {flex:1, alignItems:'flex-start', gap:3},
  playButton: {minHeight: 44, minWidth: 44, borderRadius: 8, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center'},
  pressed: {opacity: 0.65},
});
