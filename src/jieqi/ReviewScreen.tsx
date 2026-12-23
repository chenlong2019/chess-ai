import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { errorText, type JieqiArchive } from '../xiangqi/rooms/protocol';
import { RoomsError, RoomsService } from '../xiangqi/rooms/service';
import { listAIArchives, listJieqiArchives, loadAIArchive, loadJieqiArchive, type Replay, type Summary } from './archive';
import { ReviewHeader, reviewLabels, ReviewPlayer } from './ReviewPlayer';

const goBack = () => router.canGoBack() ? router.back() : router.replace('/jieqi');

/** The room stays mounted and connected. A storage failure must not prevent reviewing a finished game. */
export function RoomReplay({ archive, me, sound, onBack, retry, error }: {
  archive?: JieqiArchive; me: string; sound: boolean; onBack: () => void; retry: () => void; error: boolean;
}) {
  const colors = useAppearance();
  const [data, setData] = useState<Replay | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!archive) return;
    let active = true;
    loadJieqiArchive(me, archive.gameId, archive).then(result => { if (active) setData(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [archive, me]);
  if (data) return <ReviewPlayer replay={data} room sound={sound} onBack={onBack} />;
  return <View style={[styles.flex, { backgroundColor: colors.bg }]}>
    <ReviewHeader title="联网揭棋复盘" room onBack={onBack} />
    {failed || error ? <View style={styles.center}>
      <Text accessibilityRole="alert" style={[styles.body, { color: colors.danger }]}>暂时无法读取本局棋谱</Text>
      {!archive && <Pressable accessibilityRole="button" style={styles.card} onPress={retry}>
        <Text style={[styles.button, { color: colors.accent }]}>重试</Text>
      </Pressable>}
    </View> : <ActivityIndicator color={colors.accent} />}
  </View>;
}

const sources = { ai: 'AI 对战', online: '联网对弈' };
type Source = keyof typeof sources;

export default function ReviewScreen() {
  const colors = useAppearance();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const [filter, setFilter] = useState<Source>();
  const [view, setView] = useState<{ source: Source; data: Summary[] | Replay | string | null; login?: boolean }>({ source: 'ai', data: null });
  const { source, data } = view;
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let source: Source = id ? typeof id === 'string' && id.startsWith('ai-') ? 'ai' : 'online' : filter ?? 'ai';
    setView({ source, data: null });
    void (async () => {
      try {
        if (source === 'ai') {
          const local = id ? await loadAIArchive(id) : await listAIArchives();
          if (signal.aborted) return;
          // Keep the previous default for players who only have room records.
          if (filter || !Array.isArray(local) || local.length) return setView({ source, data: local });
          source = 'online';
          setView({ source, data: null });
        }
        const { guestId } = await new RoomsService(undefined, 'jieqi').identity(signal);
        const result = id ? await loadJieqiArchive(guestId, id) : await listJieqiArchives(guestId);
        if (!signal.aborted) setView({ source, data: result });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof RoomsError && error.code === 'AUTH_REQUIRED') {
          if (!id) return setView({ source, data: '登录后可查看当前账号的联网棋谱。', login: true });
          const next = `/jieqi/review?id=${encodeURIComponent(id)}`;
          router.replace(`/login?next=${encodeURIComponent(next)}` as never);
        } else setView({ source, data: error instanceof RoomsError ? errorText(error.code) : '无法读取本机揭棋棋谱' });
      }
    })();
    return () => controller.abort();
  }, [filter, id]));
  if (data && typeof data === 'object' && !Array.isArray(data)) return <ReviewPlayer key={data.summary.id} replay={data} onBack={goBack} />;
  return <View style={[styles.flex, { backgroundColor: colors.bg }]}>
    <ReviewHeader title="揭棋复盘" onBack={goBack} />
    {!id && <View style={styles.filters}>
      <View accessibilityRole="tablist" accessibilityLabel="棋谱来源" style={[styles.tabs, { backgroundColor: colors.secondarySurface }]}>
        {(['ai', 'online'] as const).map(key => <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: source === key }}
          aria-selected={source === key} onPress={() => setFilter(key)} style={[styles.tab, source === key && { backgroundColor: colors.surface }]}>
          <Text style={[styles.button, { color: source === key ? colors.accent : colors.secondaryText }]}>{sources[key]}</Text>
        </Pressable>)}
      </View>
    </View>}
    {!data ? <ActivityIndicator color={colors.accent} /> : typeof data === 'string'
      ? <View style={styles.center}>
        <Text accessibilityRole="alert" style={[styles.body, { color: view.login ? colors.text : colors.danger }]}>{data}</Text>
        {view.login && <Pressable accessibilityRole="button" style={styles.card} onPress={() => router.push('/login?next=/jieqi/review')}>
          <Text style={[styles.button, { color: colors.accent }]}>登录</Text>
        </Pressable>}
      </View>
      : <FlatList data={data} contentContainerStyle={styles.list} keyExtractor={item => item.id}
        ListHeaderComponent={<Text style={[styles.body, { color: colors.secondaryText }]}>{source === 'ai' ? '本机 AI 棋谱' : '本机联网棋谱'} · {data.length} 局</Text>}
        ListEmptyComponent={<Text style={[styles.body, { color: colors.text }]}>完成一局{source === 'ai' ? ' AI 对战' : '联网揭棋'}后，可在这里逐手复盘。</Text>}
        renderItem={({ item }) => {
          const { mode, title, reason } = reviewLabels(item);
          return <Pressable accessibilityRole="button" style={[styles.card, { backgroundColor: colors.surface }]}
            onPress={() => router.push({ pathname: '/jieqi/review', params: { id: item.id } })}>
            <View style={styles.flex}>
              <View style={styles.match}>
                <Text style={[styles.body, styles.flex, { color: colors.text }]}>{item.red} 对 {item.black}</Text>
                <Text style={[styles.button, { color: colors.accent }]}>{title}</Text>
              </View>
              <Text style={[styles.detail, { color: colors.secondaryText }]}>{item.localAI ? `${mode} · ` : ''}{item.step} 手 · {reason}</Text>
              <Text style={[styles.detail, { color: colors.secondaryText }]}>{new Date(item.saved).toLocaleString()}</Text>
            </View>
            <AppIcon name="chevron" size={16} color={colors.secondaryText} />
          </Pressable>;
        }} />}
  </View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { alignItems: 'center', padding: 20 },
  filters: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 6 },
  tabs: { flexDirection: 'row', padding: 3, borderRadius: 15 },
  tab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  list: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 16, gap: 12 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 18 },
  match: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 3 },
  button: { fontSize: 15, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
  detail: { fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'] },
});
