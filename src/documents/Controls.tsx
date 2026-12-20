import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState, type ComponentProps, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { toggleFavorite, useFavorites } from './favorites';
import type { Article } from './library';

export type IconName = ComponentProps<typeof AppIcon>['name'];

export function openArticle(id: string, index = 0, term = '') {
  router.push({ pathname: '/docs/[id]', params: { id, ...(index ? { section: String(index + 1) } : {}),
    ...(term ? { q: term } : {}) } });
}

export function Tool({ icon, label, press, active, disabled }: {
  icon: IconName; label: string; press: () => void; active?: boolean; disabled?: boolean;
}) {
  const c = useAppearance();
  const [hover, setHover] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    accessibilityState={{ selected: active, disabled }} onPress={press}
    {...(Platform.OS === 'web' ? { title: label } : {})}
    onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
    style={({ pressed }) => [styles.tool, (pressed || hover || active) && { backgroundColor: c.tint }, disabled && { opacity: 0.45 }]}>
    <AppIcon name={icon} size={20} color={active || hover ? c.accent : c.secondaryText}/>
  </Pressable>;
}

export function Favorite({ doc }: { doc: Article }) {
  const { saved, ready } = useFavorites();
  const active = saved.has(doc.id);
  return <Tool icon={active ? 'saved' : 'bookmark'} label={`${active ? '取消收藏' : '收藏'}：${doc.title}`}
    disabled={!ready} active={active} press={() => toggleFavorite(doc.id)}/>;
}

export function Header({ title, reader = false, children }: { title: string; reader?: boolean; children?: ReactNode }) {
  const c = useAppearance();
  const { error } = useFavorites();
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web') return;
    const previous = document.title;
    document.title = `${title} · 中国象棋`;
    return () => { document.title = previous; };
  }, [title]));
  return <View style={{ backgroundColor: c.surface, borderBottomColor: c.separator, borderBottomWidth: StyleSheet.hairlineWidth }}>
    <View style={[common.frame, common.row, styles.toolbar]}>
      <Tool label="返回" icon="back" press={() => router.canGoBack() ? router.back() : router.replace(reader ? '/docs' : '/')}/>
      <Text accessibilityRole="header" numberOfLines={1} style={[common.flex, styles.title, { color: c.text }]}>{title}</Text>
      {children}
    </View>
    {error && <Text accessibilityRole="alert" style={{ color: c.danger, textAlign: 'center', padding: 8 }}>无法读写本机收藏，变更仅本次有效</Text>}
  </View>;
}

export function Highlight({ text, term }: { text: string; term: string }) {
  const c = useAppearance();
  const at = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<Text style={{ backgroundColor: c.dark ? '#645226' : '#FFE497', color: c.text }}>
    {text.slice(at, at + term.length)}</Text>{text.slice(at + term.length)}</>;
}

export const common = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  frame: { width: '100%', maxWidth: 1152, alignSelf: 'center' },
  row: { flexDirection: 'row', alignItems: 'center' },
  small: { fontSize: 13, lineHeight: 20 },
  subtitle: { fontSize: 15, fontWeight: '600', lineHeight: 22 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  action: { minHeight: 44, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 },
});

const styles = StyleSheet.create({
  toolbar: { minHeight: 58, gap: 6, paddingHorizontal: 10, paddingVertical: 7 },
  title: { fontSize: 19, lineHeight: 27, fontWeight: '700' },
  tool: { width: 44, height: 44, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
