import { router, usePathname } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppAccess } from '../admin/AppAccess';
import { AppIcon } from './AppIcon';
import { useAppearance } from './appearance';

const tabs = [
  ['/', '首页', 'home'],
  ['/jieqi', '揭棋', 'layers'],
  ['/records', '棋谱', 'book'],
  ['/admin', '管理', 'grid'],
  ['/profile', '我的', 'person'],
] as const;

export function Navigation() {
  const path = usePathname();
  const palette = useAppearance();
  const access = useAppAccess()?.access;
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel="主导航"
      style={[styles.bar, { borderColor: palette.separator, backgroundColor: palette.surface }]}
    >
      {tabs.map(([url, label, icon]) => {
        if (url === '/admin' && (!access || access.admin?.mustChangePassword)) return null;
        const selected = path === url;
        const color = selected ? palette.accent : palette.secondaryText;
        return (
          <Pressable
            key={url}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            aria-selected={selected}
            style={({ pressed }) => [styles.item, pressed && styles.pressed]}
            onPress={() => {
              if (!selected) router.dismissTo(url);
            }}
          >
            <AppIcon name={icon} size={22} color={color} />
            <Text style={[styles.label, { color }, selected && styles.selected]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  item: { flex: 1, maxWidth: 260, minHeight: 54, gap: 3, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 12 },
  selected: { fontWeight: '600' },
  pressed: { opacity: 0.65 },
});
