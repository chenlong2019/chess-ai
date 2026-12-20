import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../../xiangqi/AppIcon';
import { useAppearance } from '../../xiangqi/appearance';
import { copyText } from '../../xiangqi/clipboard';
import type { Method } from './model';

type Icon = ComponentProps<typeof AppIcon>['name'];
export const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrap: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  title: { fontSize: 17, lineHeight: 25, fontWeight: '700' },
  text: { fontSize: 15, lineHeight: 24 },
  small: { fontSize: 13, lineHeight: 20 },
  medium: { fontSize: 14, lineHeight: 21, fontWeight: '600' },
  mono: { fontSize: 13, lineHeight: 21, fontFamily: Platform.select({ ios: 'Menlo', web: 'Consolas, monospace', default: 'monospace' }) },
  box: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  button: { minHeight: 44, minWidth: 44, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center' },
  badge: { fontWeight: '700', fontSize: 11, letterSpacing: 0.3, textAlign: 'center', lineHeight: 23, minWidth: 55, borderRadius: 5, overflow: 'hidden' },
});

const palette = {
  GET: ['#1457A4', '#E6F1FF', '#8FCAFF', '#163454'], POST: ['#076943', '#DCF6E9', '#80EBC1', '#103D32'],
  PATCH: ['#945000', '#FFF0D9', '#FFD18C', '#4B321A'], DELETE: ['#AB2537', '#FFE6EC', '#FF9EAE', '#50212B'],
  WS: ['#6E37AD', '#F1E5FF', '#D9B6FF', '#362250'],
};

export function Badge({ method }: { method: Method }) {
  const index = useAppearance().dark ? 2 : 0;
  return <Text style={[styles.badge, { color: palette[method][index], backgroundColor: palette[method][index + 1] }]}>{method}</Text>;
}

export function Action({ label, icon, press, tone = 'plain', disabled, compact, selected, testID }: {
  label: string; icon?: Icon; press: () => void; tone?: 'primary' | 'subtle' | 'plain' | 'danger'; disabled?: boolean;
  compact?: boolean; selected?: boolean; testID?: string;
}) {
  const c = useAppearance();
  const color = tone === 'danger' ? (c.dark ? '#1A1214' : '#fff') : tone === 'primary' ? c.onAccent : c.accent;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }}
    testID={testID} onPress={press} disabled={disabled} style={({ pressed }) => [styles.row, styles.button, {
      backgroundColor: tone === 'primary' ? c.accent : tone === 'danger' ? c.danger : tone === 'subtle' || pressed ? c.tint : 'transparent',
      opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
    }]}>
    {icon && <AppIcon name={icon} color={color} size={compact ? 20 : 16}/>}
    {!compact && <Text style={[styles.medium, { color }]}>{label}</Text>}
  </Pressable>;
}

export function Copy({ text, label, dark = false }: { text: string; label: string; dark?: boolean }) {
  const c = useAppearance();
  const [message, set] = useState('');
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => set(''), 1800);
    return () => clearTimeout(timer);
  }, [message]);
  const color = dark ? '#DBE3F9' : c.secondaryText;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} style={[styles.row, styles.button]}
    onPress={() => void copyText(text).catch(() => false).then(ok => set(ok ? '已复制' : '请手动复制'))}>
    <AppIcon name={message === '已复制' ? 'check' : 'copy'} size={16} color={color}/>
    {(dark || !!message) && <Text accessibilityLiveRegion="polite" style={[styles.small, { color }]}>{message || '复制'}</Text>}
  </Pressable>;
}

export function Code({ text, title, label, children, testID }: {
  text: string; title: string; label: string; children?: ReactNode; testID?: string;
}) {
  return <View style={[styles.box, { backgroundColor: '#161D2D', borderColor: '#293348' }]}>
    <View style={[styles.row, { backgroundColor: '#222B40', paddingLeft: 14, justifyContent: 'space-between' }]}>
      {children ?? <Text style={[styles.medium, styles.fill, { color: '#E1E9FA' }]}>{title}</Text>}
      <Copy text={text} label={label} dark/>
    </View>
    <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 14 }}>
      <Text selectable testID={testID} style={[styles.mono, { color: '#E8F0FF' }]}>{text}</Text>
    </ScrollView>
  </View>;
}

export function Title({ children }: { children: ReactNode }) {
  const c = useAppearance();
  return <Text accessibilityRole="header" style={[styles.title, { color: c.text }]}>{children}</Text>;
}

export function Hint({ children }: { children: ReactNode }) {
  const c = useAppearance();
  return <Text selectable style={[styles.text, { color: c.secondaryText }]}>{children}</Text>;
}
