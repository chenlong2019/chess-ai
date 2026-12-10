import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Switch, Text, View, type GestureResponderEvent, type KeyDownEvent } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';
import { useAppearance } from '../appearance';
import { cppMateThreshold } from '../ponder';
import type { ReviewAnalysisMode, ReviewAnalysisResult } from '../reviewAnalysis';
import { COLORS } from '../theme';

function scoreText(point: ReviewAnalysisResult) {
  if (point.terminal) return point.terminal;
  const score = point.redScore;
  if (score === null) return point.forced ? '唯一合法着' : '暂无评分';
  if (Math.abs(score) >= cppMateThreshold) return score > 0 ? '红方可强制取胜' : '黑方可强制取胜';
  if (score === 0) return point.proven ? '和棋 · 0 分' : '均势 · 0 分';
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

const left = 45, right = 10, top = 10, plotHeight = 112, chartHeight = 148;

interface ModeProps {
  mode: ReviewAnalysisMode;
  onModeChange: (mode: ReviewAnalysisMode) => void;
}

const searchModes = [
  {mode: 'normal', name: '普通', time: '1 秒'}, {mode: 'deep', name: '深入', time: '5 秒'},
  {mode: 'precise', name: '精确', time: '1 分钟'},
] as const;

function SearchModes({mode, onModeChange}: ModeProps) {
  const colors = useAppearance();
  return <>
    <Text style={[styles.caption, {color: colors.secondaryText}]}>每个局面用时上限</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel="每个局面的分析用时"
    style={[styles.segment, {backgroundColor: colors.secondarySurface}]}>
    {searchModes.map(option => {
      const selected = mode === option.mode;
      return <Pressable key={option.mode} accessibilityRole="radio" accessibilityState={{checked: selected}} aria-checked={selected}
        accessibilityLabel={option.name + ' ' + option.time} onPress={() => onModeChange(option.mode)}
        style={({pressed}) => [styles.modeButton, selected && {backgroundColor: colors.surface}, pressed && styles.pressed]}>
        <Text style={[styles.actionText, {color: selected ? colors.accent : colors.secondaryText}]}>{option.name}</Text>
        <Text style={[styles.caption, {color: colors.secondaryText}]}>{option.time}</Text>
      </Pressable>;
    })}
    </View>
  </>;
}

function searchStats(point: ReviewAnalysisResult) {
  const fields: string[] = [];
  if (point.depth > 0) fields.push('深度 ' + point.depth + ' 层');
  else if (point.move && point.proven && !point.forced) fields.push('残局精确解');
  if (point.depth > 0 && point.nodes !== undefined) fields.push(point.nodes.toLocaleString() + ' 节点');
  if (point.elapsedMs !== undefined) fields.push('耗时 ' + (point.elapsedMs < 1000
    ? Math.round(point.elapsedMs) + ' 毫秒' : (point.elapsedMs / 1000).toFixed(2) + ' 秒'));
  return fields.join(' · ');
}

function SearchError({error, onRetry}: {error: string; onRetry?: () => void}) {
  const colors = useAppearance();
  return <View style={styles.controlRow}>
    <Text accessibilityLiveRegion="polite" style={[styles.caption, {color: colors.danger}]}>{error}</Text>
    {onRetry && <Pressable accessibilityRole="button" onPress={onRetry} style={({pressed}) =>
      [styles.playButton, {backgroundColor: colors.tint}, pressed && styles.pressed]}>
      <Text style={[styles.actionText, {color: colors.accent}]}>重试分析</Text>
    </Pressable>}
  </View>;
}

interface TrendProps extends ModeProps {
  points: TrendPoints;
  cursor: number;
  length: number;
  onSelect: (ply: number) => void;
  moveName?: string;
  error?: string;
  onRetry?: () => void;
}

export function TrendPanel({points, cursor, length, onSelect, moveName, error, mode, onModeChange, onRetry}: TrendProps) {
  const colors = useAppearance();
  const red = colors.dark ? colors.danger : COLORS.red;
  const [width, setWidth] = useState(0);
  const plotWidth = Math.max(1, width - left - right);
  const {limit, xAt, yAt, paths, completed} = useMemo(() => {
    const limit = scaleFor(points);
    const xAt = (ply: number) => left + (length ? ply / length : 0.5) * plotWidth;
    const yAt = (score: number) => top + (1 - Math.max(-1, Math.min(1, score / limit))) * plotHeight / 2;
    const runs: {x: number; y: number}[][] = [];
    let run: {x: number; y: number}[] | undefined;
    let completed = 0;
    for (const point of points) {
      if (point) completed++;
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
    return {limit, xAt, yAt, paths, completed};
  }, [points, plotWidth, length]);
  const current = points[cursor];
  const label = cursor === 0 ? '起始局面' : '第 ' + cursor + ' 手';
  const status = current ? scoreText(current) : error ? '暂无评分' : '正在分析局面…';
  const details = current && searchStats(current);
  const midY = yAt(0);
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
    if (Number.isFinite(x)) onSelect(Math.round(Math.max(0, Math.min(1, (x - left) / plotWidth)) * length));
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
    <View style={styles.summary}>
      <Text style={[styles.value, {color: (current?.redScore ?? 0) > 0 ? red : colors.text}]}>{status}</Text>
      <Text style={[styles.caption, {color: colors.secondaryText}]}>{label}{moveName ? ' · ' + moveName : ''}</Text>
    </View>
    {!!details && <Text style={[styles.caption, {color: colors.secondaryText}]}>{details}</Text>}
    <SearchModes mode={mode} onModeChange={onModeChange}/>
    <Pressable accessible accessibilityRole="adjustable" accessibilityLabel="局势图手数"
      accessibilityValue={{min: 0, max: length, now: cursor, text: label + '，' + status}}
      aria-valuemin={0} aria-valuemax={length} aria-valuenow={cursor} aria-valuetext={label + '，' + status}
      accessibilityHint="选择手数查看棋盘" accessibilityActions={[{name: 'increment'}, {name: 'decrement'}]}
      onAccessibilityAction={({nativeEvent}) => {
        if (nativeEvent.actionName === 'increment') onSelect(Math.min(length, cursor + 1));
        if (nativeEvent.actionName === 'decrement') onSelect(Math.max(0, cursor - 1));
      }} onKeyDown={selectWithKey} onLayout={e => setWidth(e.nativeEvent.layout.width)} onPress={selectAt} style={styles.plot}>
      {width > left + right && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width={width} height={chartHeight} accessible={Platform.OS === 'web' ? undefined : false} aria-hidden>
          {[limit, 0, -limit].map(value => <Line key={value} x1={left} x2={width - right}
            y1={yAt(value)} y2={yAt(value)} stroke={value ? colors.separator : colors.secondaryText}
            strokeWidth={value ? 0.8 : 1} strokeDasharray={value ? '3 4' : undefined}/>)}
          <SvgText x={left - 7} y={top + 5} textAnchor="end" fontSize={12} fill={colors.secondaryText}>{'+' + limit}</SvgText>
          <SvgText x={left - 7} y={yAt(limit / 2) + 4} textAnchor="end" fontSize={12} fill={red}>红优</SvgText>
          <SvgText x={left - 7} y={midY + 4} textAnchor="end" fontSize={12} fill={colors.secondaryText}>0</SvgText>
          <SvgText x={left - 7} y={yAt(-limit / 2) + 4} textAnchor="end" fontSize={12} fill={colors.text}>黑优</SvgText>
          <SvgText x={left - 7} y={top + plotHeight} textAnchor="end" fontSize={12} fill={colors.secondaryText}>{'−' + limit}</SvgText>
          {paths.map(({path, area, single}, i) => single ? <Circle key={i} cx={single.x} cy={single.y} r={2.5} fill={red}/> :
            <G key={i}><Path d={area} fill={red} fillOpacity={0.09}/>
              <Path d={path} fill="none" stroke={red} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"/>
            </G>)}
          <Line x1={cursorX} x2={cursorX} y1={top} y2={top + plotHeight} stroke={colors.secondaryText} strokeDasharray="3 3"/>
          {current?.redScore != null && <Circle cx={cursorX} cy={yAt(current.redScore)} r={4.5} fill={red} stroke={colors.surface} strokeWidth={2}/>}
          <SvgText x={length ? left : xAt(0)} y={chartHeight - 5} textAnchor={length ? 'start' : 'middle'} fontSize={12} fill={colors.secondaryText}>起始</SvgText>
          {length > 0 && <SvgText x={width - right} y={chartHeight - 5} textAnchor="end" fontSize={12} fill={colors.secondaryText}>{length + ' 手'}</SvgText>}
        </Svg>
      </View>}
    </Pressable>
    <View style={styles.summary}>
      <Text style={[styles.caption, {color: colors.secondaryText}]}>已分析 {completed} / {length + 1} 个局面</Text>
      {length > 0 && <Text style={[styles.caption, {color: colors.secondaryText}]}>点图选手数</Text>}
    </View>
    {!!error && <SearchError error={error} onRetry={onRetry}/>}
  </View>;
}

interface AnalysisProps extends ModeProps {
  result?: ReviewAnalysisResult | null;
  showHints: boolean;
  onShowHintsChange: (enabled: boolean) => void;
  busy: boolean;
  error?: string;
  onRetry?: () => void;
  onPlayMove?: () => void;
}

export function SelfAnalysisPanel({result, mode, onModeChange, showHints, onShowHintsChange, busy, error, onPlayMove, onRetry}: AnalysisProps) {
  const colors = useAppearance();
  const red = colors.dark ? colors.danger : COLORS.red;
  const details = result && searchStats(result);
  return <View style={[styles.panel, {backgroundColor: colors.surface}]}>
    <View style={styles.summary}>
      <Text style={[styles.value, {color: (result?.redScore ?? 0) > 0 ? red : colors.text}]}>
        {result ? scoreText(result) : busy ? '正在分析局面…' : error ? '暂无评分' : '等待分析'}
      </Text>
      {!!details && <Text style={[styles.caption, {color: colors.secondaryText}]}>{details}</Text>}
    </View>
    <SearchModes mode={mode} onModeChange={onModeChange}/>
    {!!error && <SearchError error={error} onRetry={onRetry}/>}
    {result?.move && <View style={[styles.controlRow, {backgroundColor: colors.secondarySurface}, styles.recommendation]}>
      <View style={styles.recommendationText}>
        <Text style={[styles.caption, {color: colors.secondaryText}]}>{result.forced ? '唯一合法着法' : '推荐着法'}</Text>
        <Text style={[styles.move, {color: colors.text}]}>{result.move.name}</Text>
      </View>
      {!!onPlayMove && <Pressable accessibilityRole="button" accessibilityLabel="试走推荐着" onPress={onPlayMove}
        style={({pressed}) => [styles.playButton, {backgroundColor: colors.surface}, pressed && styles.pressed]}>
        <Text style={[styles.actionText, {color: colors.accent}]}>试走推荐着</Text>
      </Pressable>}
    </View>}
    <View style={[styles.controlRow, {borderColor: colors.separator}, styles.lastRow]}>
      <Text style={[styles.controlLabel, {color: colors.text}]}>提示箭头</Text>
      <Switch accessibilityLabel="提示箭头" value={showHints} onValueChange={onShowHintsChange}
        trackColor={{false: colors.separator, true: colors.switchOn}}/>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  panel: {borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, gap: 6},
  summary: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 5},
  value: {fontSize: 19, fontWeight: '700', flexShrink: 1, fontVariant: ['tabular-nums']},
  caption: {fontSize: 12, lineHeight: 17, flexShrink: 1, fontVariant: ['tabular-nums']},
  plot: {height: chartHeight, width: '100%'},
  controlRow: {minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6},
  controlLabel: {fontSize: 15, fontWeight: '500'},
  segment: {flexDirection: 'row', borderRadius: 10, padding: 2},
  modeButton: {flex: 1, minHeight: 44, paddingVertical: 4, alignItems: 'center', justifyContent: 'center', borderRadius: 8},
  actionText: {fontSize: 14, fontWeight: '600'},
  recommendation: {borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4},
  recommendationText: {flexShrink: 1},
  move: {fontSize: 18, fontWeight: '600'},
  playButton: {minHeight: 44, borderRadius: 8, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center'},
  lastRow: {borderTopWidth: StyleSheet.hairlineWidth},
  pressed: {opacity: 0.65},
});
