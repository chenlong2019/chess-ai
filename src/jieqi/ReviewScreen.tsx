import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { BoardWorkspace } from '../xiangqi/render/BoardWorkspace';
import { errorText, reasonText, resultText } from '../xiangqi/rooms/protocol';
import { RoomsError, RoomsService } from '../xiangqi/rooms/service';
import { formatElapsed } from '../xiangqi/rooms/session';
import { useWindowLayout } from '../xiangqi/windowLayout';
import { listJieqiArchives, loadJieqiArchive, type Replay, type Summary } from './archive';
import { moveLabel, sideName } from './labels';
import { PublicBoard } from './RoomBoard';

function Header({ detail = '揭棋复盘' }: { detail?: string }) {
  const colors = useAppearance();
  return <View style={styles.header}>
    <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.back}
      onPress={() => router.canGoBack() ? router.back() : router.replace('/jieqi')}>
      <AppIcon name="back" color={colors.accent} size={20} />
    </Pressable>
    <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, styles.flex, { color: colors.text }]}>{detail}</Text>
    <View style={styles.back} />
  </View>;
}

function Review({ replay }: { replay: Replay }) {
  const colors = useAppearance();
  const layout = useWindowLayout();
  const [cursor, setCursor] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const { game, summary, times, ai } = replay;
  const total = game.moves.length;
  const position = useMemo(() => {
    const next = game.moves[cursor];
    return next ? { ...next.before, turn: next.side, result: null, moves: game.moves.slice(0, cursor) } : game;
  }, [game, cursor]);
  const last = position.moves.at(-1);
  const elapsed = times[cursor - 1];
  const rowHeight = layout.height < 650 ? 30 : 38;
  const controls = [['开局', 0], ['上一步', cursor - 1], ['下一步', cursor + 1], ['终局', total]] as const;
  const panel = <ScrollView contentContainerStyle={styles.panel}>
    <View style={styles.row}>
      {controls.map(([label, target]) => {
        const disabled = target < 0 || target > total || target === cursor;
        return <Pressable key={label} accessibilityRole="button" disabled={disabled} onPress={() => setCursor(target)}
          style={[styles.control, { backgroundColor: colors.tint, opacity: disabled ? 0.45 : 1 }]}>
          <Text style={[styles.button, { color: colors.accent }]}>{label}</Text>
        </Pressable>;
      })}
    </View>
    <View style={styles.row}>
      <Text style={[styles.body, styles.flex, { color: colors.text }]} accessibilityLiveRegion="polite">
        {last ? `第 ${cursor} 手 · ${sideName[last.side]} · ${moveLabel(last)}` : `初始局面 · 共 ${total} 手`}
      </Text>
      <Pressable accessibilityRole="button" onPress={() => setFlipped(value => !value)} style={styles.back}>
        <Text style={[styles.button, { color: colors.accent }]}>翻转</Text>
      </Pressable>
    </View>
    {elapsed != null && <Text style={[styles.detail, { color: colors.secondaryText }]}>{ai.includes(cursor) ? 'AI · ' : ''}用时 {formatElapsed(elapsed)}</Text>}
    <Text style={[styles.body, { color: colors.text }]}>{summary.red} 对 {summary.black}</Text>
    <Text style={[styles.detail, { color: colors.secondaryText }]}>{resultText(summary.outcome)} · {reasonText(summary.outcome.reason)}</Text>
  </ScrollView>;
  return <BoardWorkspace layout={layout} header={<Header detail="联网揭棋复盘" />} footer={null}
    boardInsetHeight={rowHeight * 2} minPanelHeight={148} panel={() => panel}>
    {width => <View testID="jieqi-replay-board"><PublicBoard width={width} position={position} rowHeight={rowHeight} flipped={flipped} dark={colors.darkBoard} /></View>}
  </BoardWorkspace>;
}

export default function ReviewScreen() {
  const colors = useAppearance();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const [data, setData] = useState<Summary[] | Replay | string | null>(null);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setData(null);
    void (async () => {
      try {
        const { guestId } = await new RoomsService(undefined, 'jieqi').identity(signal);
        const result = id ? await loadJieqiArchive(guestId, id) : await listJieqiArchives(guestId);
        if (!signal.aborted) setData(result);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof RoomsError && error.code === 'AUTH_REQUIRED') {
          const next = id ? `/jieqi/review?id=${encodeURIComponent(id)}` : '/jieqi/review';
          router.replace(`/login?next=${encodeURIComponent(next)}` as never);
        } else setData(error instanceof RoomsError ? errorText(error.code) : '无法读取本机揭棋棋谱');
      }
    })();
    return () => controller.abort();
  }, [id]));
  if (data && typeof data === 'object' && !Array.isArray(data)) return <Review replay={data} />;
  return <View style={[styles.flex, { backgroundColor: colors.bg }]}>
    <Header />
    {!data ? <ActivityIndicator color={colors.accent} /> : typeof data === 'string'
      ? <Text accessibilityRole="alert" style={[styles.title, { color: colors.danger }]}>{data}</Text>
      : <FlatList data={data} contentContainerStyle={styles.list} keyExtractor={item => item.id}
        ListHeaderComponent={<Text style={[styles.body, { color: colors.secondaryText }]}>本机联网棋谱 · {data.length} 局</Text>}
        ListEmptyComponent={<Text style={[styles.body, { color: colors.text }]}>完成一局联网揭棋后，可在这里逐手复盘。</Text>}
        renderItem={({ item }) => <Pressable accessibilityRole="button" style={[styles.card, { backgroundColor: colors.surface }]}
          onPress={() => router.push({ pathname: '/jieqi/review', params: { id: item.id } })}>
          <View style={styles.flex}>
            <Text style={[styles.body, { color: colors.text }]}>{item.red} 对 {item.black}</Text>
            <Text style={[styles.detail, { color: colors.secondaryText }]}>{new Date(item.saved).toLocaleDateString()} · {item.step} 手 · {reasonText(item.outcome.reason)}</Text>
          </View>
          <Text style={[styles.button, { color: colors.accent }]}>{resultText(item.outcome)}</Text>
          <AppIcon name="chevron" size={16} color={colors.secondaryText} />
        </Pressable>} />}
  </View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: 6 },
  back: { width: 48, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  list: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 16, gap: 12 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 18 },
  panel: { gap: 6, paddingHorizontal: 10, paddingVertical: 6 },
  row: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  control: { flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  button: { fontSize: 15, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
  detail: { fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'] },
});
