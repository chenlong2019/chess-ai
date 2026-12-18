import { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type GestureResponderEvent, type KeyDownEvent } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';
import { useAppearance } from '../appearance';
import { selectedMoveTime } from '../moveTime';
import { cppMateThreshold } from '../ponder';
import type { ReviewAnalysisResult } from '../reviewAnalysis';
import { COLORS } from '../theme';
import { Sheet } from './Sheet';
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

export function TrendTimePicker({timeMs, onApply, onClose}: {
  timeMs: number; onApply: (ms:number) => void; onClose: () => void;
}) {
  const colors = useAppearance();
  const [seconds, setSeconds] = useState(String(timeMs / 1000));
  const custom = selectedMoveTime({choice:'custom', seconds});
  function apply() {
    if (custom) onApply(custom.moveTimeMs);
  }
  return <Sheet visible onClose={onClose}>
    <ScrollView style={styles.timeScroll} contentContainerStyle={styles.timeContent} keyboardShouldPersistTaps="handled">
      <View style={styles.row}>
        <Text accessibilityRole="header" style={[styles.value, {color:colors.text}]}>每步用时</Text>
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.smallButton}>
          <Text style={[styles.actionText, {color:colors.accent}]}>取消</Text>
        </Pressable>
      </View>
      <View style={styles.presets}>
        {[100,300,500,1000,3000,5000].map(ms => <Pressable key={ms} accessibilityRole="button"
          accessibilityState={{selected:timeMs === ms}} aria-selected={timeMs === ms} onPress={() => onApply(ms)}
          style={({pressed}) => [styles.preset, {backgroundColor:timeMs === ms ? colors.tint : colors.secondarySurface}, pressed && styles.pressed]}>
          <Text style={[styles.actionText, {color:timeMs === ms ? colors.accent : colors.text}]}>{ms / 1000} 秒</Text>
        </Pressable>)}
      </View>
      <View style={styles.row}>
        <Text style={[styles.actionText,{color:colors.text}]}>自定义</Text>
        <TextInput accessibilityLabel="自定义每步用时（秒）" keyboardType="decimal-pad" inputMode="decimal"
          value={seconds} onChangeText={setSeconds} onSubmitEditing={apply} selectTextOnFocus
          style={[styles.timeInput,{color:colors.text,backgroundColor:colors.secondarySurface}]}/>
        <Text style={[styles.actionText,{color:colors.text}]}>秒</Text>
        <Pressable accessibilityRole="button" accessibilityState={{disabled:!custom}} disabled={!custom} onPress={apply}
          style={({pressed}) => [styles.playButton, {backgroundColor:colors.accent}, (pressed || !custom) && styles.pressed]}>
          <Text style={[styles.actionText, {color:colors.onAccent}]}>应用</Text>
        </Pressable>
      </View>
      <Text style={[styles.caption, {color:custom ? colors.secondaryText : colors.danger}]}>
        {custom ? '仅用于局势图，范围 0.05–60 秒。' : '请输入 0.05–60 之间的秒数，最多三位小数。'}
      </Text>
    </ScrollView>
  </Sheet>;
}

interface TrendProps extends RefreshProps {
  timeMs: number;
  analyzingPly: number | null;
  onReanalyzeAll: () => void;
  onStop: () => void;
  onOpenTime: () => void;
  onOpenReport: () => void;
  height: number;
  points: TrendPoints;
  cursor: number;
  length: number;
  onSelect: (ply: number) => void;
  error?: string;
  onRetry?: () => void;
  engine?: string;
}

export function TrendPanel({height, points, cursor, length, onSelect, error, onRetry, refreshing, onReanalyze,
  timeMs, analyzingPly, onReanalyzeAll, onStop, onOpenTime, onOpenReport, engine}: TrendProps) {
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
  const status = current ? scoreText(current) : analyzingPly === cursor ? '分析中…' : '暂无评分';
  const completed = useMemo(() => points.reduce((n,point) => point ? n+1 : n, 0), [points]);
  const progress = analyzingPly !== null && points[analyzingPly]
    ? analyzingPly ? `重算第 ${analyzingPly} 手` : '重算开局'
    : completed === points.length ? '主线 · 分析完成' : `已分析 ${completed}/${points.length} 个局面`;
  const engineTag = engine ? ' · ' + engine + ' 评估' : '';
  const compact = width > 0 && width < 300;
  const shortLabels = width > 0 && width < 345;
  function action(label:string, onPress:() => void, disabled=false, text=label) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
      accessibilityState={{disabled}} onPress={onPress}
      style={({pressed}) => [styles.trendAction, pressed && {backgroundColor:colors.tint}]}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.actionText, compact && styles.compact,
        {color:disabled ? colors.secondaryText : colors.accent}]}>{text}</Text>
    </Pressable>;
  }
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
    {error ? <SearchError error={error} onRetry={onRetry}/> : <View style={styles.row}>
      <Text style={[styles.value, compact && styles.compactValue, {color:colorFor(current?.redScore ?? 0)}]}>{status}</Text>
      <View style={styles.progress}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.caption, {color:colors.secondaryText}]}>{progress + engineTag}</Text>
        {analyzingPly !== null && <Pressable accessibilityRole="button" accessibilityLabel="停止分析" onPress={onStop}
          style={({pressed}) => [styles.smallButton, pressed && styles.pressed]}>
          <Text style={[styles.actionText, {color:colors.accent}]}>停止</Text>
        </Pressable>}
      </View>
    </View>}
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
    <View style={[styles.trendActions, {borderColor:colors.separator}]}>
      {action('单步分析', onReanalyze, refreshing, refreshing ? '分析中…' : compact ? '单步' : '单步分析')}
      {action('整局重新分析', onReanalyzeAll, false, shortLabels ? '整局重算' : '整局重新分析')}
      {action('每步用时', onOpenTime, false, `${timeMs / 1000} 秒/步`)}
      {action('分析报告', onOpenReport, false, compact ? '报告' : '分析报告')}
    </View>
  </View>;
}

interface AnalysisProps extends RefreshProps {
  result?: ReviewAnalysisResult | null;
  turn: 'red' | 'black';
  busy: boolean;
  error?: string;
  onRetry?: () => void;
  onPlayMove?: () => void;
  engine?: string;
}

export function SelfAnalysisPanel({result, turn, busy, error, onPlayMove, onRetry, refreshing, onReanalyze, engine}: AnalysisProps) {
  const colors = useAppearance();
  const red = colors.dark ? colors.danger : COLORS.red;
  const move = result?.move;
  const reply = result?.reply;
  return <View style={[styles.panel, {backgroundColor: colors.surface}]}>
    {!!engine && <Text style={[styles.caption, {color:colors.secondaryText}]}>{engine + ' 评估'}</Text>}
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
  progress: {flexDirection:'row', alignItems:'center', gap:4, flexShrink:1},
  smallButton: {minWidth:44, minHeight:44, justifyContent:'center', alignItems:'center'},
  trendActions: {flexDirection:'row', borderTopWidth:StyleSheet.hairlineWidth, marginTop:4},
  trendAction: {minHeight:44, minWidth:44, flexGrow:1, flexShrink:1, alignItems:'center', justifyContent:'center', borderRadius:8},
  compact: {fontSize:13}, compactValue: {fontSize:15},
  timeScroll: {flexGrow:0, flexShrink:1}, timeContent: {paddingHorizontal:20, paddingTop:8, paddingBottom:20, gap:12},
  presets: {flexDirection:'row', flexWrap:'wrap', gap:8},
  preset: {flexBasis:'30%', flexGrow:1, minHeight:44, borderRadius:10, alignItems:'center', justifyContent:'center'},
  timeInput: {flex:1, minHeight:44, paddingHorizontal:10, borderRadius:10, fontSize:16},
  predictionRow: {flexDirection:'row', gap:12, paddingBottom:4},
  predictionColumn: {flex:1, alignItems:'flex-start', gap:3},
  playButton: {minHeight: 44, minWidth: 44, borderRadius: 8, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center'},
  pressed: {opacity: 0.65},
});
