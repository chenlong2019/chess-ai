import { useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { thinkTimes, type AISettings } from '../../modules/jieqi-engine/ai/match';
import { opposite, type Side } from '../../modules/jieqi-engine/rules';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { getPieceImage } from '../xiangqi/render/PieceLayer';
import { Sheet } from '../xiangqi/render/Sheet';
import { EnginePicker, EngineRow } from './EnginePicker';
import { automatic } from './engineOptions';
import { sideName } from './labels';
import type { AISides, LocalAISettings } from './localSession';

type Props = {
  current: LocalAISettings; restarting: boolean; close: () => void; start: (settings: LocalAISettings) => void;
};

// Web 的开、关滑块颜色分别设置。原生端沿用系统开关的尺寸和滑块。
const webSwitch = Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF', thumbColor: '#FFFFFF', style: { height: 24 } } : {};

function TimeChoices({ value, change }: { value: number; change: (ms: AISettings['timeMs']) => void }) {
  const palette = useAppearance();
  return <>
    <Text style={[styles.caption, { color: palette.secondaryText }]}>AI 每步用时上限（毫秒）</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel="AI 每步用时上限" style={[styles.times, { backgroundColor: palette.bg }]}>
      {thinkTimes.map(ms => <Pressable key={ms} accessibilityRole="radio" accessibilityLabel={`${ms} 毫秒`}
        accessibilityState={{ checked: value === ms }} aria-checked={value === ms} onPress={() => change(ms)}
        style={[styles.time, value === ms && { backgroundColor: palette.surface }]}>
        <Text style={[styles.label, { color: value === ms ? palette.accent : palette.secondaryText }]}>{ms}</Text>
      </Pressable>)}
    </View>
  </>;
}

export function AISetup({ current, restarting, close, start }: Props) {
  const palette = useAppearance();
  const [side, setSide] = useState(current.side);
  const [timeMs, setTime] = useState(current.timeMs);
  const [open, setOpen] = useState(!!current.open);
  const [engines, setEngines] = useState(current.engines ?? automatic);
  const [choosing, setChoosing] = useState(false);
  const opponent = opposite(side);
  if (choosing) return <Sheet visible alert onClose={() => setChoosing(false)} style={styles.card}>
    <EnginePicker side={opponent} value={engines[opponent]} back={() => setChoosing(false)}
      change={id => { setEngines({ ...engines, [opponent]: id }); setChoosing(false); }} />
  </Sheet>;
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
      <EngineRow opponent side={opponent} value={engines[opponent]} open={() => setChoosing(true)} />
      <TimeChoices value={timeMs} change={setTime} />
      <Text style={[styles.note, { color: palette.secondaryText }]}>{open ? '开局全亮，士可出宫，象可过河。' : 'AI 只能看到明子和它吃到的暗子。'}
        {restarting ? '\n重开会清除本局进度并重新洗牌。' : ''}</Text>
      <Pressable accessibilityRole="button" onPress={() => start({ side, timeMs, engines, ...(open && { open: true }) })}
        style={({ pressed }) => [styles.start, { backgroundColor: palette.accent, opacity: pressed ? 0.8 : 1 }]}>
        <Text style={[styles.label, { color: palette.onAccent }]}>{restarting ? '确认重开' : '开始对战'}</Text>
      </Pressable>
    </ScrollView>
  </Sheet>;
}

export function AIControlSheet({ current, sides, change, close }: {
  current: LocalAISettings; sides: AISides; change: (settings: LocalAISettings) => void; close: () => void;
}) {
  const palette = useAppearance();
  const [choosing, setChoosing] = useState<Side>();
  const { engines = automatic, paused } = current;
  if (choosing) return <Sheet visible alert onClose={() => setChoosing(undefined)} style={styles.card}>
    <EnginePicker side={choosing} value={engines[choosing]} back={() => setChoosing(undefined)}
      change={id => { change({ ...current, engines: { ...engines, [choosing]: id } }); setChoosing(undefined); }} />
  </Sheet>;
  const note = sides.red && sides.black ? (paused ? '双方 AI 已暂停，回到棋盘点「继续」。' : '双方 AI 将从当前局面自动对弈。')
    : sides.red ? '你执黑，红方由 AI 走棋。' : sides.black ? '你执红，黑方由 AI 走棋。' : '双方均由你手动走棋。';
  return <Sheet visible alert onClose={close} style={styles.card}>
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>AI 设置</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭 AI 设置" style={styles.close} onPress={close}>
          <AppIcon name="close" color={palette.secondaryText} size={20} />
        </Pressable>
      </View>
      <View style={styles.switches}>
        {(['red', 'black'] as const).map(side => {
          const label = `${sideName[side]} AI`;
          const set = (value: boolean) => change({ ...current, controls: { ...sides, [side]: value }, paused: false });
          return <View key={side} style={[styles.block, { backgroundColor: palette.bg }]}>
            <View style={styles.row}>
              <Pressable accessible={false} focusable={false} style={styles.side} onPress={() => set(!sides[side])}>
                <Image accessible={false} source={getPieceImage(side, 'king', palette.darkBoard)} style={styles.piece} />
                <Text style={[styles.label, { color: palette.text }]}>{label}</Text>
              </Pressable>
              <Switch {...webSwitch} accessibilityLabel={label} value={sides[side]} onValueChange={set}
                trackColor={{ true: palette.switchOn, false: palette.separator }} />
            </View>
            <EngineRow side={side} value={engines[side]} open={() => setChoosing(side)} />
          </View>;
        })}
      </View>
      <TimeChoices value={current.timeMs} change={timeMs => change({ ...current, timeMs })} />
      <Text accessibilityLiveRegion="polite" style={[styles.note, { color: palette.secondaryText }]}>{note}</Text>
      <Pressable accessibilityRole="button" onPress={close}
        style={({ pressed }) => [styles.start, { backgroundColor: palette.accent, opacity: pressed ? 0.8 : 1 }]}>
        <Text style={[styles.label, { color: palette.onAccent }]}>完成</Text>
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
  switches: { gap: 10 },
  block: { borderRadius: 16, paddingHorizontal: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  side: { flex: 1, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 6 },
  piece: { width: 50, height: 50, marginLeft: -6 },
  label: { fontSize: 16, lineHeight: 22, fontWeight: '600', fontVariant: ['tabular-nums'] },
  check: { position: 'absolute', top: 8, right: 8 },
  caption: { marginTop: 14, marginBottom: 6, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  times: { flexDirection: 'row', padding: 3, borderRadius: 13 },
  time: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 11 },
  note: { fontSize: 13, lineHeight: 20, marginVertical: 14, textAlign: 'center' },
  start: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 14 },
});
