import { useFocusEffect } from 'expo-router';
import { useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { BackHandler, FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { playReviewMove, positionAt } from '../../modules/jieqi-engine/review';
import type { Move, Side } from '../../modules/jieqi-engine/rules';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { useReplayPlayback } from '../xiangqi/ReplayNavigation';
import { BoardWorkspace } from '../xiangqi/render/BoardWorkspace';
import { CheckNotice } from '../xiangqi/render/CheckNotice';
import { Sheet } from '../xiangqi/render/Sheet';
import { reasonText, resultText, type GameView } from '../xiangqi/rooms/protocol';
import { clockLeft, formatClock, formatElapsed } from '../xiangqi/rooms/session';
import { useNow } from '../xiangqi/rooms/useRoom';
import { SoundEffectsContext, useGameAudio } from '../xiangqi/useGameAudio';
import { useWindowLayout } from '../xiangqi/windowLayout';
import { saveJieqiBranches, type Replay, type Summary } from './archive';
import { moveFeedback, moveLabel, resultReason, resultTitle, sideName } from './labels';
import type { JieqiRoomBoard } from './online';
import { PublicBoard } from './RoomBoard';

export function ReviewHeader({ title, onBack, room, children }: {
  title: string; onBack: () => void; room?: boolean; children?: ReactNode;
}) {
  const colors = useAppearance();
  return <View style={styles.header}>
    <Pressable accessibilityRole="button" accessibilityLabel={room ? '返回房间' : '返回'} style={styles.back} onPress={onBack}>
      <AppIcon name="back" color={colors.accent} size={20} />
      {room && <Text style={[styles.button, { color: colors.accent }]}>房间</Text>}
    </Pressable>
    <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, styles.flex, { color: colors.text }]}>{title}</Text>
    <View style={styles.back}>{children}</View>
  </View>;
}

type Live = { board: JieqiRoomBoard; game: GameView; receivedAt: number; side: Side | null };
type Props = ({ replay: Replay; live?: never } | { live: Live; replay?: never }) & {
  onBack: () => void; room?: boolean; sound?: boolean;
};
const lineName = (index: number) => index ? `变着 ${index}` : '主线';

export function reviewLabels(summary: Summary) {
  return summary.localAI
    ? { mode: summary.localAI.open ? '随机全明' : '正常揭棋', title: resultTitle(summary.outcome), reason: resultReason[summary.outcome.reason] }
    : { mode: '实战', title: resultText(summary.outcome), reason: reasonText(summary.outcome.reason) };
}

function LiveClock({ live, onBack }: { live: Live; onBack: () => void }) {
  const colors = useAppearance();
  const now = useNow(live.game.clock.running);
  const left = clockLeft(live.game, live.receivedAt, now);
  const mine = live.game.clock.turn === live.side;
  return <View style={[styles.live, { backgroundColor: colors.tint }]}>
    <Text style={[styles.button, { color: mine && left.turn < 10000 ? colors.danger : colors.accent }]}>
      {left.running ? `${mine ? '轮到你走' : sideName[live.game.clock.turn] + '走棋'} · 剩余 ${formatClock(left.turn)}` : '对局暂停'}
    </Text>
    <Pressable accessibilityRole="button" onPress={onBack} style={styles.back}>
      <Text style={[styles.button, { color: colors.accent }]}>回到对局</Text>
    </Pressable>
  </View>;
}

export function ReviewPlayer({ replay, live, onBack, room, sound }: Props) {
  const colors = useAppearance();
  const layout = useWindowLayout();
  const effects = useContext(SoundEffectsContext);
  const localAI = replay?.summary.localAI;
  const labels = replay && reviewLabels(replay.summary);
  const [flipped, setFlipped] = useState((live?.side ?? localAI?.side) === 'black');
  const [lines, setLines] = useState(() => replay?.lines ?? []);
  const [line, setLine] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [menu, setMenu] = useState<'lines' | 'moves' | null>(null);
  const [animation, setAnimation] = useState<{ move: Move; reverse: boolean } | null>(null);
  const [feedback, setFeedback] = useState<ReturnType<typeof moveFeedback>>();
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  const game = live ? live.board.position : lines[line].game;
  const total = game.moves.length;
  const ply = Math.min(cursor, total);
  const position = useMemo(() => positionAt(game, ply), [game, ply]);
  const last = position.moves.at(-1);
  const main = !live && (!ply || last === lines[0].game.moves[ply - 1]);
  const elapsed = live ? live.board.moves[ply - 1]?.elapsedMs : main ? replay.times[ply - 1] : null;
  const ai = live ? live.board.moves[ply - 1]?.ai : main && replay.ai.includes(ply);
  const rowHeight = layout.height < 650 ? 30 : 38;
  const narrow = (layout.split ? layout.railWidth : layout.width) < 320;
  const moveRowHeight = Math.ceil(58 * Math.max(1, layout.fontScale));
  const seek = useCallback((target: number) => {
    if (target < 0 || target > game.moves.length) return;
    const reverse = target === ply - 1;
    const move = reverse ? game.moves[target] : target > ply ? game.moves[target - 1] : null;
    setFeedback(undefined);
    setAnimation(move ? { move, reverse } : null);
    setCursor(target);
  }, [game, ply]);
  const playback = useReplayPlayback(ply, total, seek);
  const landed = useCallback((move: Move) => {
    if (animation?.move !== move) return;
    setAnimation(null);
    if (!animation.reverse) setFeedback(moveFeedback(move, position.result));
  }, [animation, position.result]);
  useGameAudio(false, sound ?? effects, feedback, feedback?.label === '绝杀');
  useFocusEffect(useCallback(() => {
    if (!room || Platform.OS !== 'android') return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => handler.remove();
  }, [onBack, room]));

  function switchLine(index: number) {
    playback.stop();
    setMenu(null);
    if (line === index) return;
    const selected = lines[index];
    const target = index ? selected.start + 1 : Math.min(ply, selected.game.moves.length);
    setAnimation(target ? { move: selected.game.moves[target - 1], reverse: false } : null);
    setFeedback(undefined);
    setLine(index);
    setCursor(target);
  }

  function play(from: number, to: number) {
    if (!replay || animation || playback.playing) return;
    const next = playReviewMove(lines, line, ply, from, to);
    if (!next) return;
    setFeedback(undefined);
    setAnimation({ move: next.lines[next.line].game.moves[ply], reverse: false });
    setLines(next.lines);
    setLine(next.line);
    setCursor(ply + 1);
    if (lines !== next.lines && !replay.branchError && !replay.temporary) {
      const save = ++revision.current;
      void saveJieqiBranches(replay, next.lines).then(() => {
        if (save === revision.current) setFailed(false);
      }).catch(() => { if (save === revision.current) setFailed(true); });
    }
  }

  const controls = [['开局', 0], ['上一步', ply - 1], ['下一步', ply + 1], [live ? '最新' : '终局', total]] as const;
  const header = <>
    <ReviewHeader room={room} title={live ? '本局回看' : localAI ? 'AI 对战复盘' : '联网揭棋复盘'} onBack={onBack}>
      <Pressable accessibilityRole="button" accessibilityLabel="翻转" style={styles.back} onPress={() => setFlipped(value => !value)}>
        <AppIcon name="flip" size={18} color={colors.accent} />
        <Text style={[styles.button, { color: colors.accent }]}>翻转</Text>
      </Pressable>
    </ReviewHeader>
    {live && <LiveClock live={live} onBack={onBack} />}
  </>;
  const muted = { color: colors.secondaryText };
  const accent = { color: colors.accent };
  const text = { color: colors.text };
  const panel = <ScrollView style={styles.panel} contentContainerStyle={styles.content}>
    <View style={styles.row}>
      {controls.map(([label, target]) => {
        const disabled = target < 0 || target > total || target === ply;
        return <Pressable key={label} accessibilityRole="button" disabled={disabled} onPress={() => playback.select(target)}
          style={[styles.control, { backgroundColor: colors.tint, opacity: disabled ? 0.45 : 1 }]}>
          <Text style={[styles.button, accent]}>{label}</Text>
        </Pressable>;
      })}
    </View>
    <View style={[styles.card, { backgroundColor: colors.surface }]}>
      <View style={styles.row}>
        <Text style={[styles.body, styles.flex, text]} accessibilityLiveRegion="polite">
          {last ? `第 ${ply} 手 · ${sideName[last.side]} · ${moveLabel(last)}` : `初始局面 · 共 ${total} 手`}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="着法列表" disabled={!total}
          onPress={() => { playback.stop(); setMenu('moves'); }} hitSlop={8} style={styles.moveCount}>
          <Text style={[styles.detail, total ? accent : muted]}>{ply} / {total}</Text>
          {!!total && <AppIcon name="menu" size={17} color={colors.accent} />}
        </Pressable>
      </View>
      <View style={[styles.track, { backgroundColor: colors.secondarySurface }]}>
        <View style={[styles.track, { width: `${total ? ply / total * 100 : 0}%`, backgroundColor: colors.accent }]} />
      </View>
      <View style={styles.row}>
        <Text style={[styles.detail, styles.flex, { color: position.turn === 'red' && !position.result ? colors.danger : colors.text }]}>
          {position.result ? `${resultTitle(position.result)} · ${resultReason[position.result.reason]}` : `${sideName[position.turn]}${position.check ? '应将' : '走棋'}`}
        </Text>
        {elapsed != null ? <Text style={[styles.detail, muted]}>{ai ? 'AI · ' : ''}用时 {localAI
          ? `${elapsed < 1 ? '<1' : Math.round(elapsed)} 毫秒` : formatElapsed(elapsed)}</Text>
          : ai && <Text style={[styles.detail, muted]}>AI 落子</Text>}
      </View>
    </View>
    <View style={styles.row}>
      <Pressable accessibilityRole="button" disabled={!total} onPress={playback.toggle}
        style={[styles.control, { backgroundColor: colors.surface, opacity: total ? 1 : 0.45 }]}>
        {(!narrow || !line) && <AppIcon name={playback.playing ? 'pause' : 'play'} size={17} color={colors.accent} />}
        <Text style={[styles.button, accent]}>{playback.playing ? '停止播放' : '自动播放'}</Text>
      </Pressable>
      {replay && <Pressable accessibilityRole="button" accessibilityLabel="选择变着" onPress={() => { playback.stop(); setMenu('lines'); }}
        style={[styles.control, { backgroundColor: colors.surface }]}>
        {!narrow && <AppIcon name="layers" size={17} color={colors.accent} />}
        <Text style={[styles.button, accent]}>{line ? lineName(line) : lines.length > 1 ? `主线 · ${lines.length - 1} 变着` : '选择变着'}</Text>
        {(!narrow || !line) && <AppIcon name="chevron" size={14} color={colors.accent} />}
      </Pressable>}
      {!!line && <Pressable accessibilityRole="button" style={[styles.control, { backgroundColor: colors.tint }]} onPress={() => switchLine(0)}>
        <Text style={[styles.button, accent]}>回到主线</Text>
      </Pressable>}
    </View>
    {live && <Text style={[styles.detail, muted]}>对局中仅可回看，棋钟照常计时。终局后可查看双方暗吃并推演变着。</Text>}
    {replay && labels && <>
      <Text style={[styles.detail, muted]}>{position.result ? '退回前面的局面，可以改走其他着法。'
        : line || replay.temporary || replay.branchError ? '在棋盘上继续走棋，或退回任意一步改走。' : '直接在棋盘上继续下棋或改走，变着自动保存在本机。'}</Text>
      {replay.temporary && <Text accessibilityRole="alert" style={[styles.detail, { color: colors.danger }]}>本机未能保存棋谱，本次推演仅在当前页面保留。</Text>}
      {replay.simulated && <Text style={[styles.detail, muted]}>旧谱未记录全部底牌，推演时未见过的暗子按剩余棋子模拟。</Text>}
      {(failed || replay.branchError) && <Text accessibilityRole="alert" style={[styles.detail, { color: colors.danger }]}>
        {replay.branchError ? '未能读取原变着，本次推演仅在当前页面保留。' : '变着保存失败，请检查本机存储空间。'}
      </Text>}
      <View style={[styles.meta, { borderTopColor: colors.separator }]}>
        <Text style={[styles.body, text]}>{replay.summary.red} 对 {replay.summary.black}</Text>
        <Text style={[styles.detail, muted]}>{labels.mode} · {labels.title} · {labels.reason}</Text>
      </View>
    </>}
  </ScrollView>;
  return <View style={styles.flex}>
    <BoardWorkspace layout={layout} header={header} footer={null} boardInsetHeight={rowHeight * 2}
      minPanelHeight={live ? 194 : 222} panel={() => panel}>
      {width => <View testID="jieqi-replay-board" style={{ width }}>
        <PublicBoard width={width} position={position} rowHeight={rowHeight} flipped={flipped} dark={colors.darkBoard}
          motion={animation && !animation.reverse ? animation.move : null} rewind={animation?.reverse ? animation.move : null}
          onMotionEnd={landed} onMove={replay && !playback.playing ? play : undefined} />
        {feedback?.label && <CheckNotice key={`${line}-${ply}`} label={feedback.label} />}
      </View>}
    </BoardWorkspace>
    {!!menu && <Sheet visible onClose={() => setMenu(null)}>
      <View style={[styles.row, styles.menuHeader]}>
        <Text accessibilityRole="header" style={[styles.title, styles.flex, text]}>
          {menu === 'lines' ? '选择变着' : live ? '本局着法' : `${lineName(line)} · 着法列表`}
        </Text>
        <Pressable accessibilityRole="button" style={styles.back} onPress={() => setMenu(null)}>
          <Text style={[styles.button, accent]}>关闭</Text>
        </Pressable>
      </View>
      {menu === 'moves' ? <FlatList data={game.moves} keyExtractor={(_, i) => String(i)}
        initialScrollIndex={Math.max(0, ply - 3)} getItemLayout={(_, i) => ({ length: moveRowHeight, offset: i * moveRowHeight, index: i })}
        style={styles.moveList} contentContainerStyle={styles.moveOptions} renderItem={({ item, index }) => {
          const at = index + 1;
          const selected = at === ply;
          const label = `第 ${at} 手 · ${sideName[item.side]} · ${moveLabel(item)}`;
          return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={() => {
            setMenu(null);
            if (!selected) playback.select(at);
          }} style={[styles.moveRow, { height: moveRowHeight, backgroundColor: selected ? colors.tint : colors.surface }]}>
            <Text numberOfLines={2} style={[styles.body, styles.flex, selected ? accent : text]}>{label}</Text>
            <AppIcon name={selected ? 'check' : 'chevron'} color={colors.accent} size={18} />
          </Pressable>;
        }} /> : <ScrollView contentContainerStyle={styles.options}>
        {lines.map(({ start, parent, game: branch }, index) => <Pressable key={index} accessibilityRole="button"
          accessibilityLabel={lineName(index)} accessibilityState={{ selected: index === line }} onPress={() => switchLine(index)}
          style={[styles.option, { backgroundColor: line === index ? colors.tint : colors.bg }]}>
          <View style={styles.flex}>
            <Text style={[styles.body, line === index ? accent : text]}>{lineName(index)} · 共 {branch.moves.length} 手</Text>
            <Text style={[styles.detail, muted]}>{index ? `${lineName(parent)} · 第 ${start + 1} 手 · ${moveLabel(branch.moves[start])}` : '原始实战棋谱'}</Text>
          </View>
          <AppIcon name={index === line ? 'check' : 'chevron'} color={colors.accent} size={18} />
        </Pressable>)}
        {lines.length === 1 && <Text style={[styles.detail, muted]}>在复盘棋盘上走出不同的一手，即可创建变着。</Text>}
      </ScrollView>}
    </Sheet>}
  </View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1, minHeight: 0 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 50, paddingHorizontal: 6 },
  back: { minWidth: 62, minHeight: 44, flexDirection: 'row', gap: 2, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  panel: { flex: 1, minHeight: 0 },
  content: { gap: 9, paddingHorizontal: 12, paddingTop: 5, paddingBottom: 16 },
  live: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingHorizontal: 12, marginHorizontal: 10, borderRadius: 12 },
  row: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  card: { gap: 7, paddingHorizontal: 13, paddingVertical: 10, borderRadius: 14 },
  moveCount: { minHeight: 28, flexDirection: 'row', gap: 6, alignItems: 'center' },
  menuHeader: { paddingLeft: 20, paddingRight: 6, paddingTop: 8 },
  moveList: { flexShrink: 1 },
  moveOptions: { paddingHorizontal: 12, paddingBottom: 12 },
  moveRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 8, borderRadius: 12 },
  track: { height: 3, borderRadius: 3 },
  control: { flex: 1, flexDirection: 'row', gap: 3, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  button: { fontSize: 15, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 23, fontWeight: '500' },
  detail: { fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'] },
  meta: { gap: 4, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 10 },
  options: { padding: 14, gap: 8 },
  option: { flexDirection: 'row', gap: 8, alignItems: 'center', padding: 12, borderRadius: 12 },
});
