import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../AppIcon';
import { useAppearance, type AppAppearance } from '../appearance';
import type { GameRecord } from '../recordFormat';
import type { SavedRecord } from '../recordLibrary.types';
import { resultLabel } from '../selfplayLibrary';
import { useWindowLayout } from '../windowLayout';
import { Sheet } from './Sheet';

type ReviewSummary = {
  history: readonly unknown[];
  pgnHeaders?: Record<string, string>;
  recordResult?: string;
  annotations?: Record<number, string>;
};

interface Props {
  record: SavedRecord;
  review: ReviewSummary;
  parsed: GameRecord | null;
  source?: string;
  live?: boolean;
  onClose: () => void;
}

const headerLabels: Record<string, string> = {
  Event: '赛事 / 对局',
  Site: '地点',
  Date: '对局日期',
  Round: '轮次 / 局号',
  Red: '红方',
  White: '红方',
  Black: '黑方',
  Result: '结果',
  TimeControl: '用时规则',
  Opening: '开局',
  ECO: '开局编号',
  Annotator: '记录者',
  PlyCount: '标注手数',
  Variant: '棋种',
};
const usedHeaders = new Set(['Event', 'Site', 'Date', 'Round', 'Red', 'White', 'Black', 'Result', 'TimeControl', 'Opening', 'ECO', 'Annotator', 'FEN', 'SetUp']);

function fullTime(value: number) {
  if (!Number.isFinite(value)) return '未记录';
  const date = new Date(value);
  const pad = (number: number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function sourceLabel(record: SavedRecord, source?: string, live = false) {
  if (live || source === 'replay') return '当前对局';
  if (record.id.startsWith('arena:')) return 'AI 对弈测试';
  if (record.id.startsWith('selfplay:') || source === 'selfplay') return '自对弈归档';
  if (record.title === 'AI-AI') return 'AI 自弈';
  return '我的棋谱';
}

function resultTone(result: string, colors: AppAppearance) {
  if (result === '红胜' || result === '胜利') return { color: colors.switchOn, background: colors.dark ? '#153629' : '#EAF7EE' };
  if (result === '黑胜' || result === '失败') return { color: colors.danger, background: colors.dark ? '#3A1D22' : '#FFF1F0' };
  if (result.includes('和')) return { color: colors.accent, background: colors.tint };
  return { color: colors.secondaryText, background: colors.secondarySurface };
}

function noteCount(notes?: Record<number, string>) {
  return Object.values(notes ?? {}).filter(text => text.trim()).length;
}

export function RecordInfoSheet({ record, review, parsed, source, live = false, onClose }: Props) {
  const colors = useAppearance();
  const { height } = useWindowLayout();
  const pgn = { ...(parsed?.pgnHeaders ?? {}), ...(review.pgnHeaders ?? {}) };
  const headerText = (key: string) => pgn[key]?.trim() ?? '';
  const rawResult = pgn.Result ?? review.recordResult ?? parsed?.result;
  const result = rawResult && rawResult !== '*' ? resultLabel(rawResult)
    : record.result && record.result !== '已结束' ? record.result
      : rawResult === '*' ? '进行中' : record.result ?? '未记录';
  const aiSelfPlay = record.title === 'AI-AI';
  const red = headerText('Red') || headerText('White') || (aiSelfPlay ? 'AI' : '未记录');
  const black = headerText('Black') || (aiSelfPlay ? 'AI' : '未记录');
  const moves = review.history.length || record.plies;
  const variations = parsed?.variations?.length ?? 0;
  const annotations = noteCount(parsed?.annotations ?? review.annotations)
    + (parsed?.variations ?? []).reduce((sum, variation) => sum + noteCount(variation.annotations), 0);
  const fenSide = headerText('FEN').split(/\s+/)[1];
  const customPosition = !!parsed?.setup || !!headerText('FEN') || headerText('SetUp') === '1';
  const firstTurn = parsed?.initialTurn ?? (fenSide === 'b' ? 'black' : 'red');
  const startingPosition = `${customPosition ? '自定义局面' : '标准开局'} · ${firstTurn === 'black' ? '黑方先行' : '红方先行'}`;
  const sourceText = sourceLabel(record, source, live);
  const rows: [string, string][] = [
    ['结果', result],
    ['红方', red],
    ['黑方', black],
    ...(record.player ? [['玩家执棋', '执' + record.player] as [string, string]] : []),
    ...(headerText('Event') ? [['赛事 / 对局', headerText('Event')] as [string, string]] : []),
    ...(headerText('Round') ? [['轮次 / 局号', headerText('Round')] as [string, string]] : []),
    ...(headerText('Date') ? [['对局日期', headerText('Date')] as [string, string]] : []),
    ...(headerText('Site') ? [['地点', headerText('Site')] as [string, string]] : []),
    ...(headerText('TimeControl') ? [['用时规则', headerText('TimeControl')] as [string, string]] : []),
    ...(headerText('Opening') || headerText('ECO')
      ? [['开局', [headerText('ECO'), headerText('Opening')].filter(Boolean).join(' · ')] as [string, string]] : []),
    ...(headerText('Annotator') ? [['记录者', headerText('Annotator')] as [string, string]] : []),
    ['起始局面', startingPosition],
    ['保存时间', fullTime(record.saved)],
    ['来源', sourceText],
  ];
  const extras = Object.entries(pgn)
    .filter(([key, value]) => !usedHeaders.has(key) && value.trim())
    .map(([key, value]): [string, string] => [headerLabels[key] ?? key, value.trim()]);
  const tone = resultTone(result, colors);
  const sheetHeight = Math.min(Math.max(420, height * 0.82), 720);
  const stats = [
    { label: '总手数', value: moves },
    { label: '分支', value: variations },
    { label: '注解', value: annotations },
  ];

  return <Sheet visible onClose={onClose} style={{ height: sheetHeight }}>
    <View style={[styles.header, { borderBottomColor: colors.separator }]}>
      <View style={styles.headerTitle}>
        <AppIcon name="info" size={21} color={colors.accent}/>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>棋谱信息</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭棋谱信息" onPress={onClose}
        style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
        <Text style={[styles.closeText, { color: colors.accent }]}>关闭</Text>
      </Pressable>
    </View>
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={[styles.hero, { backgroundColor: colors.secondarySurface }]}>
        <View style={[styles.heroIcon, { backgroundColor: colors.tint }]}>
          <AppIcon name="book" size={24} color={colors.accent}/>
        </View>
        <View style={styles.heroCopy}>
          <Text style={[styles.recordTitle, { color: colors.text }]} numberOfLines={3} selectable>{record.title}</Text>
          <View style={styles.tags}>
            <View style={[styles.tag, { backgroundColor: tone.background }]}>
              <Text style={[styles.tagText, { color: tone.color }]}>{result}</Text>
            </View>
            <View style={[styles.tag, { backgroundColor: colors.surface }]}>
              <Text style={[styles.tagText, { color: colors.secondaryText }]}>{sourceText}</Text>
            </View>
          </View>
        </View>
      </View>
      <View style={styles.stats}>
        {stats.map(stat => <View key={stat.label} style={[styles.stat, { backgroundColor: colors.secondarySurface }]}>
          <Text style={[styles.statValue, { color: colors.text }]}>{stat.value}</Text>
          <Text style={[styles.statLabel, { color: colors.secondaryText }]}>{stat.label}</Text>
        </View>)}
      </View>
      <Text style={[styles.sectionTitle, { color: colors.secondaryText }]}>对局信息</Text>
      <View style={styles.rows}>
        {rows.map(([label, value], index) => <View key={label}
          style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}>
          <Text style={[styles.rowLabel, { color: colors.secondaryText }]}>{label}</Text>
          <Text style={[styles.rowValue, { color: colors.text }]} selectable>{value}</Text>
        </View>)}
      </View>
      {!!extras.length && <>
        <Text style={[styles.sectionTitle, { color: colors.secondaryText }]}>PGN 标签</Text>
        <View style={styles.rows}>
          {extras.map(([label, value], index) => <View key={label}
            style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}>
            <Text style={[styles.rowLabel, { color: colors.secondaryText }]}>{label}</Text>
            <Text style={[styles.rowValue, { color: colors.text }]} selectable>{value}</Text>
          </View>)}
        </View>
      </>}
    </ScrollView>
  </Sheet>;
}

const styles = StyleSheet.create({
  header: { minHeight: 54, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { fontSize: 18, fontWeight: '700' },
  close: { minWidth: 52, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  closeText: { fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.65 },
  scroll: { flex: 1 },
  content: { padding: 16, paddingBottom: 28, gap: 14 },
  hero: { borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroIcon: { width: 46, height: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  heroCopy: { flex: 1, minWidth: 0, gap: 8 },
  recordTitle: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { minHeight: 26, paddingHorizontal: 9, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  tagText: { fontSize: 12, fontWeight: '600' },
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, borderRadius: 13, paddingVertical: 12, alignItems: 'center', gap: 3 },
  statValue: { fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] },
  statLabel: { fontSize: 12, fontWeight: '500' },
  sectionTitle: { fontSize: 13, fontWeight: '600', marginTop: 2 },
  rows: { gap: 0 },
  row: { minHeight: 44, paddingVertical: 10, flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 },
  rowLabel: { fontSize: 14, flexShrink: 0 },
  rowValue: { fontSize: 14, lineHeight: 20, fontWeight: '500', flex: 1, textAlign: 'right' },
});
