import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { errorText, reasonText, resultText, type JieqiArchive } from '../xiangqi/rooms/protocol';
import { RoomsError, RoomsService } from '../xiangqi/rooms/service';
import { listJieqiArchives, loadJieqiArchive, type Replay, type Summary } from './archive';
import { ReviewHeader, ReviewPlayer } from './ReviewPlayer';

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
  if (data && typeof data === 'object' && !Array.isArray(data)) return <ReviewPlayer key={data.summary.id} replay={data} onBack={goBack} />;
  return <View style={[styles.flex, { backgroundColor: colors.bg }]}>
    <ReviewHeader title="揭棋复盘" onBack={goBack} />
    {!data ? <ActivityIndicator color={colors.accent} /> : typeof data === 'string'
      ? <Text accessibilityRole="alert" style={[styles.body, { color: colors.danger }]}>{data}</Text>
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
  center: { alignItems: 'center', padding: 20 },
  list: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 16, gap: 12 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 18 },
  button: { fontSize: 15, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
  detail: { fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'] },
});
