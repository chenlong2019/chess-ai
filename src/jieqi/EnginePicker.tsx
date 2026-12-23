import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { Side } from '../../modules/jieqi-engine/rules';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { cppIds, engineIds, engines, isCpp, type CppProfile, type EngineId } from './engineOptions';
import { sideName } from './labels';
import { cppProfiles } from './localAI';

type Props = { side: Side; value: EngineId };

export function EngineRow({ side, value, open, opponent }: Props & { open: () => void; opponent?: boolean }) {
  const p = useAppearance();
  const title = opponent ? '对手引擎' : `${sideName[side]}引擎`;
  return <Pressable testID={`jieqi-engine-${side}`} accessibilityRole="button" accessibilityLabel={title}
    accessibilityValue={{ text: engines[value].label }} onPress={open}
    style={({ pressed }) => [styles.row, { backgroundColor: pressed ? p.tint : p.bg },
      opponent ? styles.opponent : { borderTopWidth: StyleSheet.hairlineWidth, borderColor: p.separator }]}>
    <Text style={[styles.label, { color: p.text }]}>{title}</Text>
    <Text style={[styles.value, { color: p.accent }]}>{engines[value].label}</Text>
    <AppIcon name="chevron" color={p.secondaryText} size={16} />
  </Pressable>;
}

export function EnginePicker({ side, value, change, back }: Props & { change: (id: EngineId) => void; back: () => void }) {
  const p = useAppearance();
  const compact = useWindowDimensions().height < 665;
  const [profiles, setProfiles] = useState<CppProfile[]>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    cppProfiles(controller.signal).then(result => {
      if (!controller.signal.aborted) setProfiles(result);
    });
    return () => controller.abort();
  }, [revision]);
  const web = Platform.OS === 'web';
  const complete = profiles?.length === cppIds.length;
  const hint = !profiles ? '正在检查 C++ 引擎…' : complete
    ? web ? 'JS 在浏览器运行，C++ 在服务端运行。' : '所有引擎均在本机计算。'
    : web ? (profiles.length ? '服务仅提供部分 C++ 档位' : 'C++ 未连接，可用本机 JS')
    : Platform.OS === 'ios' ? '需要安装包含相应 C++ 引擎的新版 App。' : '当前设备可使用本机 JS 引擎。';
  return <>
    <View style={[styles.heading, compact && styles.compactHeading]}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回引擎设置" onPress={back} style={styles.back}>
        <AppIcon name="back" color={p.accent} size={22} />
      </Pressable>
      <Text accessibilityRole="header" style={[styles.title, { color: p.text }]}>{sideName[side]}引擎</Text>
    </View>
    <ScrollView contentContainerStyle={styles.list} testID="jieqi-engine-list">
      <View accessibilityRole="radiogroup" accessibilityLabel="选择引擎" style={[styles.options, compact && styles.compactOptions]}>
        {engineIds.map(id => {
          const selected = id === value;
          const disabled = isCpp(id) && !profiles?.includes(id);
          const { label, detail } = engines[id];
          return <Pressable key={id} testID={`jieqi-choice-${id}`} accessibilityRole="radio" accessibilityLabel={label}
            accessibilityHint={detail} accessibilityState={{ checked: selected, disabled }} aria-checked={selected}
            disabled={disabled} onPress={() => change(id)}
            style={({ pressed }) => [styles.option, compact && styles.compactOption, { backgroundColor: selected || pressed ? p.tint : p.bg,
              borderColor: selected ? p.accent : 'transparent', opacity: disabled ? 0.55 : 1 }]}>
            <View style={styles.copy}>
              <Text style={[styles.label, { color: selected ? p.accent : p.text }]}>{label}</Text>
              <Text style={[styles.detail, { color: p.secondaryText }]}>{detail}</Text>
            </View>
            {selected ? <AppIcon name="check" color={p.accent} size={22} />
              : <View style={[styles.check, { borderColor: p.separator }]} />}
          </Pressable>;
        })}
      </View>
    </ScrollView>
    <View style={[styles.hint, compact && styles.compactHint]}>
      <Text accessibilityLiveRegion="polite" style={[styles.detail, styles.copy, { color: p.secondaryText }]}>{hint}</Text>
      {web && profiles && !complete && <Pressable accessibilityRole="button" style={styles.retry}
        onPress={() => { setProfiles(undefined); setRevision(n => n + 1); }}>
        <Text style={[styles.label, { color: p.accent }]}>重试</Text>
      </Pressable>}
    </View>
  </>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 6 },
  opponent: { borderRadius: 13, paddingHorizontal: 13, marginTop: 14 },
  label: { fontSize: 16, fontWeight: '600', lineHeight: 22 },
  value: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: '600', textAlign: 'right' },
  heading: { flexDirection: 'row', alignItems: 'center', minHeight: 58, paddingHorizontal: 10 },
  compactHeading: { minHeight: 48 },
  title: { fontSize: 20, lineHeight: 28, fontWeight: '700' },
  back: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  list: { paddingHorizontal: 16, paddingVertical: 2 },
  options: { gap: 7 },
  compactOptions: { gap: 4 },
  option: { flexDirection: 'row', alignItems: 'center', minHeight: 62, paddingHorizontal: 12, paddingVertical: 8,
    gap: 8, borderWidth: 1.5, borderRadius: 14 },
  compactOption: { minHeight: 54, paddingHorizontal: 10, paddingVertical: 4 },
  copy: { flex: 1, gap: 2 },
  detail: { fontSize: 13, lineHeight: 18 },
  check: { width: 20, height: 20, marginHorizontal: 1, borderRadius: 10, borderWidth: 1.5 },
  hint: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingVertical: 6, paddingHorizontal: 20 },
  compactHint: { minHeight: 48, paddingVertical: 2, paddingHorizontal: 16 },
  retry: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
});
