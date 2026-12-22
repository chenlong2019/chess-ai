import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { thinkTimes, type AISettings } from '../../modules/jieqi-engine/ai/match';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { getPieceImage } from '../xiangqi/render/PieceLayer';
import { Sheet } from '../xiangqi/render/Sheet';

type Props = {
  current: AISettings; restarting: boolean; close: () => void; start: (settings: AISettings) => void;
};

export function AISetup({ current, restarting, close, start }: Props) {
  const palette = useAppearance();
  const [side, setSide] = useState(current.side);
  const [timeMs, setTime] = useState(current.timeMs);
  const [open, setOpen] = useState(!!current.open);
  return <Sheet visible alert onClose={close} style={styles.card}>
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{restarting ? '重新开局' : 'AI 对战'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="取消" style={styles.close} onPress={close}>
          <AppIcon name="close" color={palette.secondaryText} size={20} />
        </Pressable>
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel="选择执方" style={styles.choices}>
        {(['red', 'black'] as const).map(color => {
          const selected = side === color;
          const label = color === 'red' ? '执红先手' : '执黑后手';
          return <Pressable key={color} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: selected }} aria-checked={selected}
            onPress={() => setSide(color)} style={[styles.choice, { backgroundColor: selected ? palette.tint : palette.bg,
              borderColor: selected ? palette.accent : 'transparent' }]}>
            <Image accessible={false} source={getPieceImage(color, 'king', palette.darkBoard)} style={styles.king} />
            <Text style={[styles.label, { color: selected ? palette.accent : palette.text }]}>{label}</Text>
            {selected && <View style={styles.check}><AppIcon name="check" color={palette.accent} size={17} /></View>}
          </Pressable>;
        })}
      </View>
      <Text style={[styles.caption, { color: palette.secondaryText }]}>开局方式</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="开局方式" style={[styles.times, { backgroundColor: palette.bg }]}>
        {([false, true] as const).map(isOpen => {
          const label = isOpen ? '随机全明' : '正常揭棋';
          const selected = open === isOpen;
          return <Pressable key={label} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: selected }}
            aria-checked={selected} onPress={() => setOpen(isOpen)} style={[styles.time, selected && { backgroundColor: palette.surface }]}>
            <Text style={[styles.label, { color: selected ? palette.accent : palette.secondaryText }]}>{label}</Text>
          </Pressable>;
        })}
      </View>
      <Text style={[styles.caption, { color: palette.secondaryText }]}>AI 每步用时上限（毫秒）</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="AI 每步用时上限" style={[styles.times, { backgroundColor: palette.bg }]}>
        {thinkTimes.map(ms => <Pressable key={ms} accessibilityRole="radio" accessibilityLabel={`${ms} 毫秒`}
          accessibilityState={{ checked: timeMs === ms }} aria-checked={timeMs === ms} onPress={() => setTime(ms)}
          style={[styles.time, timeMs === ms && { backgroundColor: palette.surface }]}>
          <Text style={[styles.label, { color: timeMs === ms ? palette.accent : palette.secondaryText }]}>{ms}</Text>
        </Pressable>)}
      </View>
      <Text style={[styles.note, { color: palette.secondaryText }]}>{open ? '开局全亮，士可出宫，象可过河。' : 'AI 只能看到明子和它吃到的暗子。'}
        {restarting ? '\n重开会清除本局进度并重新洗牌。' : ''}</Text>
      <Pressable accessibilityRole="button" onPress={() => start({ side, timeMs, ...(open && { open: true }) })}
        style={({ pressed }) => [styles.start, { backgroundColor: palette.accent, opacity: pressed ? 0.8 : 1 }]}>
        <Text style={[styles.label, { color: palette.onAccent }]}>{restarting ? '确认重开' : '开始对战'}</Text>
      </Pressable>
    </ScrollView>
  </Sheet>;
}

const styles = StyleSheet.create({
  card: { maxWidth: 388, borderRadius: 22 },
  content: { paddingHorizontal: 20, paddingBottom: 20, paddingTop: 10 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  title: { fontSize: 22, fontWeight: '700', lineHeight: 30 },
  close: { width: 44, height: 44, marginRight: -10, justifyContent: 'center', alignItems: 'center' },
  choices: { flexDirection: 'row', gap: 10 },
  choice: { flex: 1, alignItems: 'center', borderRadius: 16, borderWidth: 1.5, paddingBottom: 12, paddingTop: 4 },
  king: { width: 74, height: 74, marginBottom: -3 },
  label: { fontSize: 16, lineHeight: 22, fontWeight: '600', fontVariant: ['tabular-nums'] },
  check: { position: 'absolute', top: 8, right: 8 },
  caption: { marginTop: 14, marginBottom: 6, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  times: { flexDirection: 'row', padding: 3, borderRadius: 13 },
  time: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 11 },
  note: { fontSize: 13, lineHeight: 20, marginVertical: 14, textAlign: 'center' },
  start: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 14 },
});
