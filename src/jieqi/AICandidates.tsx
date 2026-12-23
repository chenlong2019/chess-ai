import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import type { Choice } from '../../modules/jieqi-engine/ai/moveOrder';
import type { Candidate } from '../../modules/jieqi-engine/ai/search';
import { movingKind, type Board, type Side } from '../../modules/jieqi-engine/rules';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { Sheet } from '../xiangqi/render/Sheet';
import { ranked, type AIReply, type AIReport, type SimulationMove } from './aiReport';
import { engines, isSimulation, type EngineId } from './engineOptions';
import { glyph, moveNotation, sideName } from './labels';

type Props = {
  board: Board; side: Side; ply: number; reply?: AIReply; thinking: boolean; idleText?: string;
  wide: boolean; rows: number; timeMs: number; engine: EngineId; finished: boolean; open: () => void;
};

function notation(board: Board, move: Choice | null) {
  if (!move) return '—';
  const piece = board[move.from];
  return piece ? moveNotation(piece.side, movingKind(piece), move.from, move.to) : '—';
}

function points(score: number) {
  const value = Math.round(score * 10) / 10;
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
}

function depth(analysis: AIReport, compact = false) {
  if ('simulations' in analysis) return `最深 ${analysis.depth} 手`;
  const label = `深度 ${analysis.depth} 层`;
  if (analysis.depth > 2) return label + (analysis.complete ? ' · 全搜' : ' · 选搜');
  if (analysis.complete || !analysis.depth) return label;
  if (compact || analysis.depth === 1) return label + ' · 限时';
  return label + ' · 部分应手';
}

function engineName(engine: AIReply['engine'], report: AIReport) {
  if ('simulations' in report) return engines[report.profile].label;
  return engine === 'TypeScript' ? 'JS' : engine;
}

function Stats({ engine, report }: { engine: AIReply['engine']; report: AIReport }) {
  const p = useAppearance();
  const version = 'simulations' in report ? '' : report.engineVersion === '2.2.0' ? '2.2' : report.engineVersion === '2.1.0' ? '2.1'
    : report.version === 2 ? '2.0' : '';
  return <View style={styles.stats}>
    <Text style={[styles.engine, { backgroundColor: p.tint, color: p.accent }]}>{engineName(engine, report)}{version && ` V${version}`}</Text>
    <Text testID="jieqi-depth" style={[styles.strong, { color: p.text }]}>{depth(report)}</Text>
    <Text style={[styles.small, { color: p.secondaryText }]}>{'simulations' in report ? `${report.simulations.toLocaleString('en-US')} 次模拟`
      : `${Math.round(report.elapsedMs)} ms · ${report.nodes.toLocaleString('en-US')} 节点`}</Text>
  </View>;
}

function mean(item: SimulationMove) {
  return item.visits ? `${item.mean > 0 ? '+' : ''}${item.mean.toFixed(3)}` : '—';
}

function Line({ item, rank, board, chosen, showDepth }: { item: Candidate | SimulationMove; rank: number; board: Board; chosen: boolean; showDepth?: boolean }) {
  const p = useAppearance();
  return <>
    <Text style={[styles.rank, { color: chosen ? p.accent : p.secondaryText }]}>{rank}</Text>
    <Text style={[styles.move, { color: chosen ? p.accent : p.text }, chosen && styles.bold]}>{notation(board, item)}</Text>
    {showDepth && 'score' in item && <Text style={[styles.small, { color: p.secondaryText }]}>{item.depth} 层</Text>}
    {chosen && <Text style={[styles.selected, { color: p.onAccent, backgroundColor: p.accent }]}>实走</Text>}
    {'visits' in item && <Text style={[styles.small, { color: p.secondaryText }]}>{item.visits.toLocaleString('en-US')} 次</Text>}
    <Text style={[styles.score, { color: chosen ? p.accent : p.text }]}>{'visits' in item ? mean(item) : points(item.score)}</Text>
  </>;
}

export function AICandidates({ board, reply, side, ply, thinking, idleText, wide, rows, timeMs, engine, finished, open }: Props) {
  const p = useAppearance();
  const report = reply?.analysis;
  const openBoard = !board.some(piece => piece?.hidden);
  const count = report?.candidates.length ?? 0;
  const simulation = report ? 'simulations' in report : isSimulation(engine);
  const tight = !wide && (simulation || reply?.engine === 'TypeScript');
  // 棋盘右侧预留统计行和排名高度，切换思考状态时不挪动悔棋、重开等操作。
  const minHeight = wide ? (rows ? 112 + rows * 36 : 74) : 44;
  const placeholder = wide && rows >= 2 && !report;
  const timeLimit = `${timeMs} ms 上限`;
  const empty = reply && !report ? '当前引擎仅返回落点' : report ? '未完成首层' : finished ? '本局已结束'
    : idleText ?? (thinking ? `${engines[engine].label} 正在搜索…` : ply ? '下次 AI 落子后显示' : '等待 AI 落子');
  return <Pressable testID="jieqi-candidates" accessibilityRole="button" accessibilityLabel="查看 AI 候选着法"
    disabled={!count} onPress={open} style={({ pressed }) => [styles.card, { minHeight, backgroundColor: pressed ? p.secondarySurface : p.surface }]}>
    <View style={[styles.header, tight && styles.tightHeader]}>
      {(wide || !report) && <AppIcon name="chart" color={p.accent} size={18} />}
      <Text style={[styles.title, tight && styles.tightTitle, { color: p.text }]}>{wide ? 'AI 候选着法' : report ? `${sideName[side]}候选` : 'AI 候选'}</Text>
      {!wide && reply && report && <>
        <Text style={[styles.engine, tight && styles.tightEngine, { color: p.accent, backgroundColor: p.tint }]}>{engineName(reply.engine, report)}</Text>
        <Text testID="jieqi-depth" style={[styles.strong, { color: p.text }]}>{depth(report, true)}</Text>
      </>}
      <View style={styles.space} />
      {count ? <View style={styles.link}>
        <Text style={[styles.strong, { color: p.accent }]}>{wide ? `全部 ${count}` : `${count} 着`}</Text>
        <AppIcon name="chevron" color={p.accent} size={15} />
      </View> : <Text style={[styles.small, { color: p.secondaryText }]}>{placeholder ? (idleText ? timeLimit : `${sideName[side]} · ${timeLimit}`) : empty}</Text>}
    </View>
    {placeholder && <View style={styles.waiting}>
      <View style={[styles.icon, { backgroundColor: p.tint }]}>
        {thinking ? <ActivityIndicator color={p.accent} /> : <AppIcon name="cpu" color={p.accent} size={26} />}
      </View>
      <Text style={[styles.title, { color: p.text }]}>{empty}</Text>
      {!finished && !reply && <Text style={[styles.small, { color: p.secondaryText }]}>{simulation ? '可查看模拟次数、最长路径和平均收益'
        : openBoard ? '可查看搜索深度、局面分和对手应手' : '可查看搜索深度、期望分和揭子概率'}</Text>}
    </View>}
    {wide && reply && report && <Stats engine={reply.engine} report={report} />}
    {!!count && report && rows > 0 && <View style={styles.preview}>
      {wide && <View style={[styles.row, styles.columns, { borderColor: p.separator }]}>
        <Text style={[styles.small, { color: p.secondaryText }]}>{sideName[side]} · 第 {ply} 手</Text>
        <Text style={[styles.small, { color: p.secondaryText }]}>{simulation ? '访问次数 · 平均收益' : openBoard ? '局面分' : '期望分'}</Text>
      </View>}
      {('simulations' in report ? report.candidates : ranked(report)).slice(0, rows).map((item, i) => {
        const chosen = item.from === reply?.best.from && item.to === reply.best.to;
        return <View key={`${item.from}-${item.to}`} testID={`jieqi-top-${i}`} style={[styles.row, wide && styles.wideRow,
          chosen && { backgroundColor: p.tint }]}>
          <Line item={item} rank={i + 1} board={board} chosen={chosen} showDepth={wide && 'complete' in report && !report.complete && report.depth > 2} />
        </View>;
      })}
    </View>}
  </Pressable>;
}

function SimulationDetails({ item, total, tactical }: { item: SimulationMove; total: number; tactical: boolean }) {
  const p = useAppearance();
  const share = total ? `${(100 * item.visits / total).toFixed(1)}%` : '—';
  return <View testID="jieqi-simulation-detail" style={[styles.branches, { backgroundColor: p.bg }]}>
    <Text style={[styles.small, { color: p.text }]}>访问占比 {share} · 平均收益 {mean(item)}</Text>
    {item.provenWin || item.provenLoss ? <Text style={[styles.strong, { color: p.accent }]}>{item.provenWin ? '已证胜着' : '已证败着'}</Text>
      : tactical && item.mateRisk !== undefined && <Text style={[styles.small, { color: p.secondaryText }]}>
        一步败局风险 {(item.mateRisk * 100).toFixed(1)}%
      </Text>}
  </View>;
}

function Branches({ board, item, side, openBoard }: { board: Board; item: Candidate; side: Side; openBoard: boolean }) {
  const p = useAppearance();
  const muted = { color: p.secondaryText };
  const ink = { color: p.text };
  if (openBoard) {
    const line = item.branches[0];
    return <View testID="jieqi-open-reply" style={[styles.branches, styles.branch, { backgroundColor: p.bg }]}>
      <Text style={[styles.small, styles.space, muted]}>{line.check ? '将军 · ' : ''}对手应手</Text>
      <Text style={[styles.strong, ink]}>{notation(board, line.reply)}</Text>
    </View>;
  }
  return <View testID="jieqi-branches" style={[styles.branches, { backgroundColor: p.bg }]}>
    <View style={styles.branch}>
      <Text style={[styles.small, styles.space, muted]}>揭子</Text>
      <Text style={[styles.small, styles.probability, muted]}>概率</Text>
      <Text style={[styles.small, styles.value, muted]}>分数</Text>
      <Text style={[styles.small, styles.answer, muted]}>对手应手</Text>
    </View>
    {item.branches.map(b => <View key={b.revealed ?? 'open'} style={styles.branch}>
      <Text style={[styles.strong, styles.space, ink]}>{b.revealed ? glyph[side][b.revealed] : '明子'}{b.check ? ' 将军' : ''}</Text>
      <Text style={[styles.small, styles.probability, ink]}>{Math.round(b.probability * 1000) / 10}%</Text>
      <Text style={[styles.small, styles.value, ink]}>{points(b.score)}</Text>
      <Text style={[styles.small, styles.answer, ink]}>{notation(board, b.reply)}</Text>
    </View>)}
  </View>;
}

export function CandidateSheet({ board, side, ply, reply, close }: Pick<Props, 'board' | 'side' | 'ply'> & { reply: AIReply; close: () => void }) {
  const p = useAppearance();
  const [expanded, setExpanded] = useState(0);
  const list = useRef<ScrollViewInstance>(null);
  const report = reply.analysis;
  if (!report) return null;
  const openBoard = !board.some(piece => piece?.hidden);
  const simulation = 'simulations' in report;
  const selective = !simulation && !report.complete && report.depth > 2;
  const deepCount = selective ? report.candidates.filter(c => c.depth === report.depth).length : 0;
  return <Sheet visible onClose={close}>
    <View style={[styles.sheetHeader, { borderColor: p.separator }]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.sheetTitle, styles.space, { color: p.text }]}>{sideName[side]} AI · 第 {ply} 手</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭候选面板" onPress={close} style={styles.close}>
          <AppIcon name="close" color={p.secondaryText} />
        </Pressable>
      </View>
      <Stats engine={reply.engine} report={report} />
      {selective && <Text testID="jieqi-coverage" style={[styles.small, { color: p.text }]}>
        {report.candidates.length} 着全搜至 {report.fullDepth} 层，前 {deepCount} 着选搜至 {report.depth} 层
      </Text>}
      {simulation ? <>
        <Text testID="jieqi-simulations" style={[styles.small, { color: p.text }]}>JQ2 V{report.version} · {Math.round(report.elapsedMs)} ms · {report.nodes.toLocaleString('en-US')} 节点</Text>
        <Text style={[styles.small, { color: p.secondaryText }]}>最深手数取自最长模拟。优先考虑已证胜负，再按访问次数排序。平均收益从 −1 到 +1，越高越有利于{sideName[side]}。</Text>
      </> : <Text style={[styles.small, { color: p.secondaryText }]}>{openBoard ? (selective ? '同层按局面分排序' : `${report.candidates.length} 种候选 · 按局面分排序`)
        : selective ? '同层按期望分排序' : `${report.candidates.length} 种候选 · 按揭子概率加权`}，分数越高越有利于{sideName[side]}</Text>}
    </View>
    <ScrollView ref={list} testID="jieqi-candidate-list" contentContainerStyle={styles.list}>
      {(simulation ? report.candidates : ranked(report)).map((item, i) => {
        const chosen = item.from === reply.best.from && item.to === reply.best.to;
        const show = expanded === i;
        const details = 'visits' in item ? `访问 ${item.visits} 次，平均收益 ${mean(item)}`
          : `${selective ? `${item.depth} 层，` : ''}${openBoard ? '局面分' : '期望分'} ${points(item.score)}`;
        return <View key={`${item.from}-${item.to}`} onLayout={event => {
          if (show) list.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 8), animated: false });
        }}>
          <Pressable testID={`jieqi-candidate-${i}`} accessibilityRole="button" accessibilityState={{ expanded: show }} aria-expanded={show}
            accessibilityLabel={`第 ${i + 1} 名，${notation(board, item)}${chosen ? '，实走' : ''}，${details}`}
            onPress={() => setExpanded(show ? -1 : i)} style={({ pressed }) => [styles.row, styles.sheetRow,
              (chosen || pressed) && { backgroundColor: p.tint }]}>
            <Line item={item} rank={i + 1} board={board} chosen={chosen} showDepth={selective} />
            <View style={show && styles.down}><AppIcon name="chevron" color={p.secondaryText} size={16} /></View>
          </Pressable>
          {show && ('visits' in item ? simulation && <SimulationDetails item={item} total={report.simulations} tactical={report.profile === 'tactical'} />
            : <Branches item={item} board={board} side={side} openBoard={openBoard} />)}
        </View>;
      })}
    </ScrollView>
  </Sheet>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, paddingHorizontal: 12 },
  waiting: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 7, paddingBottom: 20 },
  icon: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 26, marginBottom: 4 },
  header: { flexDirection: 'row', alignItems: 'center', alignContent: 'center', minHeight: 44, gap: 6, flexWrap: 'wrap' },
  tightHeader: { gap: 3 },
  tightTitle: { fontSize: 14 },
  tightEngine: { paddingHorizontal: 4 },
  space: { flex: 1 },
  title: { fontSize: 16, fontWeight: '700' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  stats: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7, marginBottom: 8 },
  engine: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7, fontSize: 12, lineHeight: 16, fontWeight: '700' },
  strong: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  small: { fontSize: 13, lineHeight: 19, fontVariant: ['tabular-nums'] },
  preview: { paddingBottom: 8 },
  columns: { borderTopWidth: StyleSheet.hairlineWidth, justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 30, paddingHorizontal: 8, gap: 6, borderRadius: 9 },
  wideRow: { minHeight: 36 },
  rank: { minWidth: 20, fontSize: 13, fontVariant: ['tabular-nums'] },
  move: { flex: 1, fontSize: 15, lineHeight: 21 },
  bold: { fontWeight: '700' },
  selected: { fontSize: 11, fontWeight: '600', borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2 },
  score: { minWidth: 56, textAlign: 'right', fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  sheetHeader: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetTitle: { fontSize: 19, lineHeight: 26, fontWeight: '700' },
  close: { width: 44, height: 44, marginRight: -10, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 20 },
  sheetRow: { minHeight: 44 },
  down: { transform: [{ rotate: '90deg' }] },
  branches: { borderRadius: 12, paddingHorizontal: 10, paddingVertical: 7, marginVertical: 4 },
  branch: { flexDirection: 'row', alignItems: 'center', minHeight: 28, gap: 4 },
  probability: { flex: 1, minWidth: 48, textAlign: 'right' },
  value: { flex: 1.1, minWidth: 70, textAlign: 'right' },
  answer: { flex: 1.25, minWidth: 68, textAlign: 'right' },
});
