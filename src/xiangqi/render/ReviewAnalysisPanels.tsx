import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type GestureResponderEvent, type KeyDownEvent } from 'react-native';
import Svg, { Circle, G, Line, Path } from 'react-native-svg';
import { useAppearance } from '../appearance';
import { cppMateThreshold } from '../ponder';
import type { ReviewAnalysisResult } from '../reviewAnalysis';
import { COLORS } from '../theme';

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

const chartHeight = 52, chartInset = 5;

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
  points: TrendPoints;
  cursor: number;
  length: number;
  onSelect: (ply: number) => void;
  error?: string;
  onRetry?: () => void;
}

export function TrendPanel({points, cursor, length, onSelect, error, onRetry, refreshing, onReanalyze}: TrendProps) {
  const colors = useAppearance();
  const red = colors.dark ? colors.danger : COLORS.red;
  const [width, setWidth] = useState(0);
  const plotWidth = Math.max(1, width - chartInset * 2);
  const {xAt, yAt, paths} = useMemo(() => {
    const limit = scaleFor(points);
    const xAt = (ply: number) => chartInset + (length ? ply / length : 0.5) * plotWidth;
    const yAt = (score: number) => chartInset + (1 - Math.max(-1, Math.min(1, score / limit))) * (chartHeight / 2 - chartInset);
    const runs: {x: number; y: number}[][] = [];
    let run: {x: number; y: number}[] | undefined;
    for (const point of points) {
      if (point?.redScore == null) {
        run = undefined;
        continue;
      }
      if (!run) { run = []; runs.push(run); }
      run.push({x: xAt(point.ply), y: yAt(point.redScore)});
    }
    const paths = runs.map(run => {
      const path = run.map(({x,y}, i) => (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1)).join(' ');
      const area = path + ' L' + run[run.length - 1].x + ',' + yAt(0) + ' L' + run[0].x + ',' + yAt(0) + ' Z';
      return {path, area, single: run.length === 1 ? run[0] : null};
    });
    return {xAt, yAt, paths};
  }, [points, plotWidth, length]);
  const current = points[cursor];
  const label = cursor === 0 ? '起始局面' : '第 ' + cursor + ' 手';
  const status = current ? scoreText(current) : error ? '暂无评分' : '分析中…';
  const cursorX = xAt(cursor);

  function selectAt(event: GestureResponderEvent) {
    let x = event.nativeEvent.locationX;
    if (Platform.OS === 'web') {
      const element = event.currentTarget as unknown as HTMLElement;
      const e = event.nativeEvent as unknown as MouseEvent & Partial<TouchEvent>;
      const pointer = e.changedTouches?.[0] ?? e;
      const bounds = element.getBoundingClientRect();
      if (bounds.width && Number.isFinite(pointer.clientX)) x = (pointer.clientX - bounds.left) * width / bounds.width;
    }
    if (Number.isFinite(x)) onSelect(Math.round(Math.max(0, Math.min(1, (x - chartInset) / plotWidth)) * length));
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
      <Text style={[styles.value, styles.trendScore, {color: (current?.redScore ?? 0) > 0 ? red : colors.text}]}>{status}</Text>
      <Pressable accessible accessibilityRole="adjustable" accessibilityLabel="局势图手数"
        accessibilityValue={{min: 0, max: length, now: cursor, text: label + '，' + status}}
        aria-valuemin={0} aria-valuemax={length} aria-valuenow={cursor} aria-valuetext={label + '，' + status}
        accessibilityHint="选择手数查看棋盘" accessibilityActions={[{name: 'increment'}, {name: 'decrement'}]}
        onAccessibilityAction={({nativeEvent}) => {
          if (nativeEvent.actionName === 'increment') onSelect(Math.min(length, cursor + 1));
          if (nativeEvent.actionName === 'decrement') onSelect(Math.max(0, cursor - 1));
        }} onKeyDown={selectWithKey} onLayout={e => setWidth(e.nativeEvent.layout.width)} onPress={selectAt} style={styles.plot}>
        {width > chartInset * 2 && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width={width} height={chartHeight} accessible={Platform.OS === 'web' ? undefined : false} aria-hidden>
            <Line x1={chartInset} x2={width - chartInset} y1={yAt(0)} y2={yAt(0)} stroke={colors.separator}/>
            {paths.map(({path, area, single}, i) => single ? <Circle key={i} cx={single.x} cy={single.y} r={2.5} fill={red}/> :
              <G key={i}><Path d={area} fill={red} fillOpacity={0.09}/>
                <Path d={path} fill="none" stroke={red} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"/>
              </G>)}
            <Line x1={cursorX} x2={cursorX} y1={chartInset} y2={chartHeight - chartInset} stroke={colors.secondaryText} strokeDasharray="3 3"/>
            {current?.redScore != null && <Circle cx={cursorX} cy={yAt(current.redScore)} r={4.5} fill={red} stroke={colors.surface} strokeWidth={2}/>}
          </Svg>
        </View>}
      </Pressable>
      <RefreshButton refreshing={refreshing} onReanalyze={onReanalyze}/>
    </View>
    {!!error && <SearchError error={error} onRetry={onRetry}/>}
  </View>;
}

interface AnalysisProps extends RefreshProps {
  result?: ReviewAnalysisResult | null;
  busy: boolean;
  error?: string;
  onRetry?: () => void;
  onPlayMove?: () => void;
}

export function SelfAnalysisPanel({result, busy, error, onPlayMove, onRetry, refreshing, onReanalyze}: AnalysisProps) {
  const colors = useAppearance();
  const red = colors.dark ? colors.danger : COLORS.red;
  const move = result?.move;
  return <View style={[styles.panel, {backgroundColor: colors.surface}]}>
    <View style={styles.row}>
      <Text style={[styles.value, {color: (result?.redScore ?? 0) > 0 ? red : colors.text}]}>
        {result ? scoreText(result) : busy ? '分析中…' : '暂无评分'}
      </Text>
      {move && (onPlayMove ? <Pressable accessibilityRole="button" accessibilityLabel={'试走推荐着 ' + move.name} onPress={onPlayMove}
        style={({pressed}) => [styles.playButton, {backgroundColor: colors.tint}, pressed && styles.pressed]}>
        <Text style={[styles.actionText, {color: colors.accent}]}>{'试走 ' + move.name}</Text>
      </Pressable> : <Text style={[styles.actionText, {color: colors.text}]}>{'推荐 ' + move.name}</Text>)}
      <RefreshButton refreshing={refreshing} onReanalyze={onReanalyze}/>
    </View>
    {!!error && <SearchError error={error} onRetry={onRetry}/>}
  </View>;
}

const styles = StyleSheet.create({
  panel: {borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4},
  row: {minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  value: {fontSize: 17, fontWeight: '600', flexShrink: 1, fontVariant: ['tabular-nums']},
  trendScore: {width: '34%', maxWidth: 112},
  caption: {fontSize: 13, flexShrink: 1},
  plot: {height: chartHeight, flex: 1},
  actionText: {fontSize: 15, fontWeight: '600'},
  refreshButton: {minHeight:44, minWidth:64, alignItems:'center', justifyContent:'center'},
  playButton: {minHeight: 44, minWidth: 44, maxWidth: '62%', borderRadius: 8, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center'},
  pressed: {opacity: 0.65},
});
