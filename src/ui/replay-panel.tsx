import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { PieceColor } from '../xiangqi/types';
import { ActionRow, chrome, Icon, ui } from './game-chrome';

type Move = { turn: PieceColor; name: string };
interface Props {
  boardHeader?: ReactElement; notation: Move[]; cursor: number; onSelect: (index: number) => void;
  result?: string; files: ReactNode; onContinue: () => void;
}

export function ReplayPanel({ boardHeader, notation, cursor, onSelect, result, files, onContinue }: Props) {
  const [tab, setTab] = useState(0);
  const list = useRef<FlatList<Move>>(null);
  const { fontScale } = useWindowDimensions();
  const rowHeight = Math.max(44, Math.ceil(fontScale * 30 + 14));
  const pinned = !boardHeader;
  const [listHeight, setListHeight] = useState(0);

  useEffect(() => {
    if (!pinned || tab !== 0 || !listHeight) return;
    const offset = Math.max(0, (cursor - 0.5) * rowHeight - listHeight / 2);
    list.current?.scrollToOffset({ offset, animated: false });
  }, [cursor, listHeight, pinned, rowHeight, tab]);

  const selector = <View style={styles.selector}>
    <SegmentedControl values={['着法记录', '棋谱与存档']} selectedIndex={tab} accessibilityLabel="打谱面板"
      onChange={event => setTab(event.nativeEvent.selectedSegmentIndex)} />
  </View>;
  const header = boardHeader && <View>{boardHeader}{selector}</View>;
  const resume = <ActionRow icon="play" label={cursor < notation.length ? '从此续下（舍弃后续）' : '继续对局'} onPress={onContinue} />;
  return <View style={styles.panel}>
    {pinned && selector}
    {tab === 0 ? <>
      <FlatList ref={list} data={notation} extraData={cursor} style={[styles.list, pinned && chrome.card]}
        onLayout={event => setListHeight(event.nativeEvent.layout.height)}
        ListHeaderComponent={header} ListFooterComponent={pinned ? undefined : resume}
        ListEmptyComponent={<Text style={[chrome.note, styles.empty]}>暂无着法</Text>}
        getItemLayout={pinned ? (_, index) => ({ index, length: rowHeight, offset: rowHeight * index }) : undefined}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item, index }) => {
          const selected = cursor === index + 1;
          return <Pressable accessibilityRole="button" accessibilityState={{ selected }} aria-selected={selected}
            accessibilityLabel={`第 ${index + 1} 手，${item.turn === 'red' ? '红方' : '黑方'}，${item.name}`}
            onPress={() => onSelect(index + 1)} style={({ pressed }) => [styles.move, { height: rowHeight }, (pressed || selected) && styles.current]}>
            <Text style={styles.index}>{index + 1}</Text>
            <Text style={[styles.side, item.turn === 'red' && styles.red]}>{item.turn === 'red' ? '红方' : '黑方'}</Text>
            <Text style={styles.name}>{item.name}</Text>{selected && <Icon name="done" size={16} />}
          </Pressable>;
        }} />
      {result && <Text style={chrome.note}>{result}</Text>}
      {pinned && resume}
    </> : <ScrollView contentContainerStyle={styles.files}>{header}{files}</ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { flex: 1, minHeight: 0 }, selector: { paddingVertical: 7 }, list: { flex: 1, minHeight: 0 },
  files: { gap: 14, paddingBottom: 12 }, empty: { paddingVertical: 12, paddingHorizontal: 15 },
  move: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 13, backgroundColor: ui.surface },
  current: { backgroundColor: ui.blueWash }, index: { minWidth: 25, fontSize: 14, color: ui.secondary, fontVariant: ['tabular-nums'] },
  side: { color: ui.secondary, fontSize: 14 }, red: { color: ui.red }, name: { flex: 1, color: ui.ink, fontWeight: '500', fontSize: 16 },
});
