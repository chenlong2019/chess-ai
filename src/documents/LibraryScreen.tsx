import { useDeferredValue, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { useWindowLayout } from '../xiangqi/windowLayout';
import { common, Favorite, Header, Highlight, openArticle, Tool, type IconName } from './Controls';
import { categories, isDraft, library, search } from './library';
import { useFavorites } from './favorites';
import { ApiEntry } from './api/Entry';

const icons: Record<string, IconName> = {
  '全部文档': 'grid', '使用指南': 'book', '产品设计': 'edit', '系统架构': 'folder', 'API 参考': 'code',
  '象棋引擎': 'cpu', '测试与评估': 'chart',
};
const all = '全部文档';
const groups = [all, ...categories];

function Result({ item, term, wide }: { item: ReturnType<typeof search>[number]; term: string; wide: boolean }) {
  const { doc, snippet, index, rank } = item;
  const c = useAppearance();
  const [hover, setHover] = useState(false);
  return <View style={[common.row, styles.result, { borderBottomColor: c.separator }, hover && { backgroundColor: c.bg }]}>
    <Pressable accessibilityRole="link" accessibilityLabel={doc.title} testID={`doc-${doc.id}`}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      style={({ pressed }) => [common.flex, styles.article, pressed && { opacity: 0.6 }]}
      onPress={() => openArticle(doc.id, index, term)}>
      <View style={[common.row, { gap: 8 }]}>
        <Text style={[styles.label, { color: c.accent }]}>{doc.category}</Text>
        {isDraft(doc) && <Text style={[common.small, { color: c.secondaryText }]}>设计稿</Text>}
        <Text style={[common.small, { color: c.secondaryText }]}>{rank >= 3 ? `命中第 ${index + 1} 章` : `${doc.sections.length} 章`}</Text>
      </View>
      <Text style={[styles.name, wide && { fontSize: 18 }, { color: hover ? c.accent : c.text }]}>
        <Highlight text={doc.title} term={term}/>
      </Text>
      <Text numberOfLines={2} style={[styles.summary, { color: c.secondaryText }]}>
        <Highlight text={snippet} term={term}/>
      </Text>
    </Pressable>
    <Favorite doc={doc}/>
  </View>;
}

export default function LibraryScreen() {
  const c = useAppearance();
  const { columns: wide } = useWindowLayout();
  const [query, setQuery] = useState('');
  const term = useDeferredValue(query.trim());
  const [category, select] = useState(all);
  const [onlySaved, setOnlySaved] = useState(false);
  const { saved } = useFavorites();
  const matches = useMemo(() => search(onlySaved ? library.filter(doc => saved.has(doc.id)) : library, term),
    [onlySaved, saved, term]);
  const results = category === all ? matches : matches.filter(({ doc }) => doc.category === category);
  const input = <View style={[common.row, styles.input, { backgroundColor: c.bg }, wide && { width: 400 }]}>
    <AppIcon name="search" size={18} color={c.secondaryText}/>
    <TextInput accessibilityLabel="搜索文档" testID="docs-search" value={query} onChangeText={setQuery}
      style={[common.flex, styles.search, { color: c.text }]} returnKeyType="search" autoCapitalize="none"
      autoCorrect={false} maxLength={96} placeholder="搜索标题、正文或 API 路径" placeholderTextColor={c.secondaryText}/>
    {!!query && <Tool icon="close" label="清空搜索" press={() => setQuery('')}/>}
  </View>;
  const filters = groups.map(group => {
    const selected = category === group;
    const count = group === all ? matches.length : matches.filter(({ doc }) => doc.category === group).length;
    const color = selected ? c.accent : c.secondaryText;
    return <Pressable key={group} accessibilityRole="tab" accessibilityLabel={group} accessibilityState={{ selected }}
      onPress={() => select(group)} style={({ pressed }) => [common.row, styles.filter,
        wide ? styles.wideFilter : { borderBottomWidth: 2, borderBottomColor: selected ? c.accent : 'transparent' },
        (pressed || (wide && selected)) && { backgroundColor: c.tint }]}>
      {wide && <AppIcon name={icons[group]} size={18} color={color}/>}
      <Text style={[common.subtitle, wide && common.flex, { color, fontWeight: selected ? '700' : '500' }]}>{group}</Text>
      {wide && <Text style={[common.small, { color }]}>{count}</Text>}
    </Pressable>;
  });
  return <View style={[common.flex, { backgroundColor: c.surface }]} testID="docs-center">
    <Header title="文档中心">
      {wide && input}
      <ApiEntry/>
      <Pressable accessibilityRole="button" accessibilityLabel="我的收藏" accessibilityState={{ selected: onlySaved }}
        style={[common.action, { borderRadius: 8 }, onlySaved && { backgroundColor: c.tint }]}
        onPress={() => setOnlySaved(value => !value)}>
        <AppIcon name={onlySaved ? 'saved' : 'bookmark'} size={18} color={onlySaved ? c.accent : c.secondaryText}/>
        <Text style={[common.subtitle, { color: onlySaved ? c.accent : c.secondaryText }]}>{wide ? '我的收藏' : '收藏'} {saved.size}</Text>
      </Pressable>
    </Header>
    {!wide && <View style={[styles.filters, { borderBottomColor: c.separator }]}>
      {input}
      <ScrollView accessibilityRole="tablist" horizontal showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 22 }}>{filters}</ScrollView>
    </View>}
    <View style={[common.frame, common.flex, { flexDirection: 'row' }]}>
      {wide && <ScrollView accessibilityRole="tablist" keyboardShouldPersistTaps="handled"
        style={[styles.rail, { borderRightColor: c.separator }]} contentContainerStyle={styles.railBody}>
        <Text style={[common.small, { color: c.secondaryText, padding: 12 }]}>文档分类</Text>
        {filters}
      </ScrollView>}
      <ScrollView key={`${onlySaved}:${category}:${term}`} style={common.flex} testID="docs-list" keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag" contentContainerStyle={[styles.list, wide && styles.wideList]}>
        <View style={[common.row, { gap: 10, flexWrap: 'wrap' }]}>
          <Text accessibilityRole="header" style={[styles.heading, wide && { fontSize: 24 }, { color: c.text }]}>
            {term ? '搜索结果' : onlySaved ? '我的收藏' : category}
          </Text>
          <Text accessibilityLiveRegion="polite" style={[common.small, { color: c.secondaryText }]}>{results.length} 篇</Text>
        </View>
        {results.map(item => <Result key={item.doc.id} item={item} term={term} wide={wide}/>)}
        {!results.length && <View style={common.empty}>
          <AppIcon name={onlySaved ? 'bookmark' : 'search'} color={c.secondaryText} size={30}/>
          <Text style={[common.subtitle, { color: c.text }]}>{onlySaved && !saved.size ? '暂无收藏' : '没有找到相关文档'}</Text>
          <Pressable accessibilityRole="button" style={common.action} onPress={() => { setOnlySaved(false); select(all); setQuery(''); }}>
            <Text style={[common.subtitle, { color: c.accent }]}>查看全部文档</Text>
          </Pressable>
        </View>}
      </ScrollView>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  filters: { paddingTop: 12, paddingHorizontal: 16, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  input: { height: 44, borderRadius: 8, paddingLeft: 12, gap: 8 },
  search: { height: 44, fontSize: 16, paddingVertical: 0, paddingHorizontal: 4 },
  filter: { minHeight: 46, gap: 12 },
  wideFilter: { paddingHorizontal: 12, borderRadius: 8 },
  rail: { flexGrow: 0, flexShrink: 0, width: 240, borderRightWidth: StyleSheet.hairlineWidth },
  railBody: { paddingHorizontal: 16, paddingTop: 20, gap: 4 },
  list: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 48 },
  wideList: { paddingHorizontal: 44, paddingTop: 32 },
  heading: { fontSize: 19, lineHeight: 32, fontWeight: '700' },
  result: { gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, paddingRight: 2 },
  article: { gap: 5, paddingVertical: 18 },
  label: { fontSize: 13, fontWeight: '600', lineHeight: 20 },
  name: { fontSize: 17, lineHeight: 25, fontWeight: '600' },
  summary: { fontSize: 14, lineHeight: 22 },
});
