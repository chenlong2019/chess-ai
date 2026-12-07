import { Color } from 'expo-router';
import { SymbolView, type AndroidSymbol, type SFSymbol } from 'expo-symbols';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export const ui = {
  page: Color.ios.systemGroupedBackground ?? '#F2F2F7',
  surface: Color.ios.secondarySystemGroupedBackground ?? '#FFFFFF',
  ink: Color.ios.label ?? '#1C1C1E',
  secondary: Color.ios.secondaryLabel ?? '#62636B',
  line: Color.ios.separator ?? '#D4D4DA',
  tint: Color.ios.systemBlue ?? '#065FC4',
  fill: Color.ios.tertiarySystemFill ?? '#E7E8EE',
  red: '#AC3343', redWash: '#FBEAEB', graphite: '#363A43', grayWash: '#EBEDF2',
  blueWash: '#E8F0FC', warning: '#A52C33',
};

const symbols = {
  menu: ['ellipsis.circle', 'more_horiz'], undo: ['arrow.uturn.backward', 'undo'],
  replay: ['book.pages', 'menu_book'], settings: ['slider.horizontal.3', 'tune'],
  back: ['chevron.backward', 'arrow_back'], forward: ['chevron.forward', 'chevron_right'],
  previous: ['chevron.left', 'chevron_left'], first: ['backward.end', 'first_page'],
  last: ['forward.end', 'last_page'], play: ['play.fill', 'play_arrow'],
  person: ['person.fill', 'person'], computer: ['cpu', 'memory'],
  save: ['tray.and.arrow.down', 'save'], load: ['tray.and.arrow.up', 'folder_open'],
  import: ['square.and.arrow.down', 'download'], export: ['square.and.arrow.up', 'ios_share'],
  clear: ['eraser', 'ink_eraser'], flip: ['arrow.triangle.2.circlepath', 'sync'],
  turn: ['arrow.left.arrow.right', 'swap_horiz'], done: ['checkmark', 'check'],
} as const satisfies Record<string, readonly [SFSymbol, AndroidSymbol]>;

type IconName = keyof typeof symbols;
export function Icon({ name, size = 21, color = ui.tint }: { name: IconName; size?: number; color?: ColorValue }) {
  const [ios, material] = symbols[name];
  return <SymbolView name={{ ios, android: material, web: material }} size={size} tintColor={color}
    accessible={false} importantForAccessibility="no-hide-descendants" />;
}

export function Toolbar({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={[styles.dockSpace, { paddingBottom: Math.max(insets.bottom, 10) }]}>
    <View style={styles.dock}>{children}</View>
  </View>;
}

type ActionProps = { label: string; icon: IconName; onPress: () => void; disabled?: boolean };
export function Tool({ label, icon, onPress, disabled = false }: ActionProps) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    onPress={onPress} disabled={disabled} style={({ pressed }) => [styles.tool, pressed && styles.pressed, disabled && styles.disabled]}>
    <Icon name={icon} size={22} color={disabled ? ui.secondary : ui.tint} />
    <Text style={styles.toolText}>{label}</Text>
  </Pressable>;
}

export function ActionRow({ label, icon, onPress, disabled = false }: ActionProps) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} accessibilityState={{ disabled }}
    onPress={onPress} style={({ pressed }) => [styles.actionRow, pressed && styles.pressed, disabled && styles.disabled]}>
    <Icon name={icon} size={19} /><Text style={styles.actionLabel}>{label}</Text>
    <Icon name="forward" size={13} color={ui.secondary} />
  </Pressable>;
}

export function SectionTitle({ children, detail }: { children: string; detail?: string }) {
  return <View style={styles.sectionHeading}>
    <Text accessibilityRole="header" style={styles.sectionTitle}>{children}</Text>
    {detail && <Text style={styles.metadata}>{detail}</Text>}
  </View>;
}

export const chrome = StyleSheet.create({
  screen: { flex: 1, backgroundColor: ui.page },
  title: { color: ui.ink, fontSize: 34, fontWeight: '700', letterSpacing: -0.8 },
  card: { backgroundColor: ui.surface, borderRadius: 20, borderCurve: 'continuous' },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: ui.line, marginHorizontal: 16 },
  body: { fontSize: 16, color: ui.ink, lineHeight: 23 },
  note: { fontSize: 14, color: ui.secondary, lineHeight: 20 },
  error: { fontSize: 15, color: ui.warning, lineHeight: 21 },
});

const styles = StyleSheet.create({
  dockSpace: { paddingTop: 6, paddingHorizontal: 16, alignItems: 'center', backgroundColor: ui.page },
  dock: { width: '100%', maxWidth: 560, flexDirection: 'row', padding: 4, backgroundColor: ui.surface,
    borderRadius: 32, borderCurve: 'continuous', boxShadow: '0px 2px 10px rgba(25, 31, 46, 0.08)' },
  tool: { flex: 1, minHeight: 51, alignItems: 'center', justifyContent: 'center', paddingVertical: 4, gap: 3, borderRadius: 26 },
  toolText: { color: ui.ink, fontSize: 12, fontWeight: '500', textAlign: 'center' },
  pressed: { backgroundColor: ui.fill }, disabled: { opacity: 0.46 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 16,
    paddingVertical: 9, borderRadius: 12, borderCurve: 'continuous' },
  actionLabel: { flex: 1, color: ui.ink, fontSize: 16 },
  sectionHeading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, paddingHorizontal: 3 },
  sectionTitle: { flexShrink: 1, color: ui.ink, fontSize: 19, fontWeight: '700' },
  metadata: { color: ui.secondary, fontSize: 13, fontVariant: ['tabular-nums'] },
});
