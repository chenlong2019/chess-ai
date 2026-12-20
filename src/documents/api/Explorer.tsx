import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Fragment, useCallback, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import { AppIcon } from '../../xiangqi/AppIcon';
import { useAppearance } from '../../xiangqi/appearance';
import { useWindowLayout } from '../../xiangqi/windowLayout';
import spec from '../generated/openapi.json';
import { Action, Badge, Copy, Hint, styles as s, Title } from './Elements';
import { accessNames, operations, type Operation, type Spec } from './model';
import { Errors, Request, Responses } from './Reference';
import { TryPanel, useRequestDraft } from './TryPanel';
import { local, origin } from './transport';

const all = operations(spec as unknown as Spec);
const groups = spec.tags.map(t => t.name);
const count = all.filter(op => op.method !== 'WS').length;
const tabs = ['请求参数', '返回结构', '错误码', '在线调试'] as const;

function download() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'xiangqi-v1.openapi.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Index({ selected, select }: { selected?: Operation; select: (op: Operation) => void }) {
  const c = useAppearance();
  const { columns } = useWindowLayout();
  const [expanded, set] = useState(selected?.group ?? groups[0]);
  const [query, search] = useState('');
  const list = useRef<ScrollViewInstance>(null);
  const [last, remember] = useState(selected?.id);
  // Retain filters on a phone while unmounting the offscreen rows and keyboard.
  if (!columns && selected) return null;
  const focus = selected?.id ?? last;
  const reveal = (y: number) => list.current?.scrollTo({ y: Math.max(0, y - 116), animated: false });
  const terms = query.trim().toLowerCase().split(/\s+/);
  const visible = all.filter(op => terms.every(word => op.search.includes(word)));
  const searching = !!query.trim();
  return <View testID="api-index" style={[st.index, { borderRightColor: c.separator, backgroundColor: c.dark ? c.bg : '#F8F9FC' },
    columns ? { width: 322, borderRightWidth: StyleSheet.hairlineWidth } : s.fill]}>
    <View style={{ padding: 16, gap: 12 }}>
      <View style={[s.row, { justifyContent: 'space-between' }]}>
        <Title>{searching ? '搜索结果' : '接口目录'}</Title>
        <Text accessibilityLiveRegion="polite" style={[s.small, { color: c.secondaryText }]}>
          {searching ? `${visible.length} 个操作` : `${count} HTTP · ${all.length - count} WS`}
        </Text>
      </View>
      <View style={[s.row, s.box, { backgroundColor: c.surface, borderColor: c.separator, paddingLeft: 12 }]}>
        <AppIcon name="search" size={17} color={c.secondaryText}/>
        <TextInput testID="api-search" accessibilityLabel="搜索接口" value={query} onChangeText={search} placeholder="搜索接口、路径或错误码"
          style={[s.fill, { minHeight: 44, fontSize: 15, color: c.text }]} placeholderTextColor={c.secondaryText}
          maxLength={96} autoCapitalize="none" autoCorrect={false} returnKeyType="search"/>
        {!!query && <Action icon="close" label="清空搜索" compact press={() => search('')}/>}
      </View>
    </View>
    <ScrollView key={query} ref={list} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={s.fill}
      contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 32, gap: 4 }}>
      {groups.map(group => {
        const items = visible.filter(op => op.group === group);
        if (!items.length) return null;
        const open = searching || expanded === group;
        return <Fragment key={group}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={group}
            disabled={searching} onPress={() => set(open ? '' : group)} style={({ pressed }) => [s.row, st.section, pressed && { backgroundColor: c.tint }]}>
            <View style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }}><AppIcon name="chevron" size={14} color={c.secondaryText}/></View>
            <Text style={[s.fill, s.medium, { color: c.text }]}>{group}</Text>
            <Text style={[s.small, { color: c.secondaryText }]}>{items.length}</Text>
          </Pressable>
          {open && items.map(op => <Row key={op.id} op={op} active={selected?.id === op.id}
            reveal={focus === op.id && (!searching || !columns) ? reveal : undefined}
            press={() => { set(group); remember(op.id); select(op); }}/>)}
        </Fragment>;
      })}
      {!visible.length && <View style={{ alignItems: 'center', gap: 12, marginTop: 40 }}>
        <AppIcon name="search" size={26} color={c.secondaryText}/>
        <Hint>没有匹配的接口</Hint>
        <Action label="查看全部接口" press={() => search('')}/>
      </View>}
    </ScrollView>
  </View>;
}

function Row({ op, press, active, reveal }: { op: Operation; press: () => void; active: boolean; reveal?: (y: number) => void }) {
  const c = useAppearance();
  const [hover, enter] = useState(false);
  return <Pressable accessibilityRole="link" accessibilityLabel={`${op.method} ${op.path} ${op.summary}`} testID={`op-${op.id}`}
    onLayout={reveal && (event => reveal(event.nativeEvent.layout.y))}
    accessibilityState={{ selected: active }} onHoverIn={() => enter(true)} onHoverOut={() => enter(false)} onPress={press}
    style={({ pressed }) => [s.row, st.item, (active || hover || pressed) && { backgroundColor: active ? c.tint : c.secondarySurface }]}>
    <Badge method={op.method}/>
    <View style={s.fill}>
      <Text numberOfLines={1} style={[s.medium, { color: active ? c.accent : c.text }]}>{op.summary}</Text>
      <Text numberOfLines={2} style={[s.mono, { fontSize: 12, lineHeight: 17, color: c.secondaryText }]}>{op.path.slice('/api/v1'.length)}</Text>
    </View>
  </Pressable>;
}

function Detail({ op }: { op: Operation }) {
  const c = useAppearance();
  const { columns, width } = useWindowLayout();
  const [tab, switchTo] = useState<typeof tabs[number]>('请求参数');
  const draft = useRequestDraft(op);
  const panel = useRef<ScrollViewInstance>(null);
  const reveal = useCallback((y: number) => panel.current?.scrollTo({ y: y > 220 ? y - 86 : 0, animated: false }), []);
  const pad = columns ? 34 : 16;
  return <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <View testID="api-detail" style={s.fill}>
      <View style={{ paddingHorizontal: pad, borderBottomColor: c.separator, borderBottomWidth: StyleSheet.hairlineWidth }}>
        <View style={[s.row, { paddingTop: columns ? 26 : 12, justifyContent: 'space-between', flexWrap: 'wrap' }]}>
          <View style={s.row}>
            <Text style={[s.small, { color: c.secondaryText }]}>{op.group}</Text>
            <AppIcon name="chevron" size={12} color={c.secondaryText}/>
            <Text selectable style={[s.mono, { color: c.accent }]}>{op.id}</Text>
          </View>
          <View style={[s.row, { gap: 4 }]}>
            {op.access !== 'public' && <AppIcon name="lock" size={14} color={c.secondaryText}/>}
            <Text style={[s.small, { color: c.secondaryText }]}>{accessNames[op.access]}</Text>
          </View>
        </View>
        <Text selectable accessibilityRole="header" style={[st.heading, !columns && { fontSize: 19, lineHeight: 26, marginVertical: 10 }, { color: c.text }]}>{op.summary}</Text>
        <View style={[s.row, s.box, { minHeight: 52, paddingLeft: 12, borderColor: c.separator, backgroundColor: c.dark ? c.bg : '#F8F9FC' }]}>
          <Badge method={op.method}/>
          <Text selectable testID="api-path" style={[s.fill, s.mono, { fontSize: columns ? 15 : 13, fontWeight: '600', color: c.text }]}>{op.path}</Text>
          <Copy text={op.path} label="复制接口路径"/>
        </View>
        <View accessibilityRole="tablist" style={[s.row, { gap: columns ? 28 : 0, marginTop: columns ? 14 : 6 }]}>
          {tabs.map(name => {
            const active = name === tab;
            const color = active || name === '在线调试' ? c.accent : c.secondaryText;
            return <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: active }} accessibilityLabel={name}
              style={[s.row, st.tab, !columns && s.fill, { borderBottomColor: active ? c.accent : 'transparent' }]}
              onPress={() => switchTo(name)}>
              {name === '在线调试' && width >= 420 && <AppIcon name="play" color={color} size={14}/>}
              <Text style={[s.medium, { fontSize: width < 370 ? 13 : 15, color, fontWeight: active ? '700' : '500' }]}>{name}</Text>
            </Pressable>;
          })}
        </View>
      </View>
      <ScrollView key={tab} ref={panel} style={s.fill} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" testID="api-panel"
        contentContainerStyle={{ paddingTop: columns ? 25 : 18, paddingHorizontal: pad, paddingBottom: 64, gap: 16 }}>
        {tab === '请求参数' ? <Request op={op}/> : tab === '返回结构' ? <Responses op={op}/> : tab === '错误码' ? <Errors op={op}/> : <TryPanel op={op} reveal={reveal} draft={draft}/>}
      </ScrollView>
    </View>
  </KeyboardAvoidingView>;
}

export default function Explorer() {
  const c = useAppearance();
  const { columns, width } = useWindowLayout();
  const { operation } = useLocalSearchParams<{ operation?: string }>();
  const selected = operation ? all.find(op => op.id === operation) : columns ? all[0] : undefined;
  const detail = !!selected && !columns;
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web') return;
    const previous = document.title;
    document.title = `${selected ? `${selected.summary} · ` : ''}接口文档 · 中国象棋`;
    return () => { document.title = previous; };
  }, [selected]));
  function back() {
    if (detail) router.setParams({ operation: undefined });
    else if (router.canGoBack()) router.back();
    else router.replace('/docs');
  }
  return <View testID="api-explorer" style={[s.fill, { backgroundColor: c.surface }]}>
    <View style={[s.row, st.bar, { borderBottomColor: c.separator }]}>
      <Action icon="back" label={detail ? '返回接口目录' : '返回文档中心'} compact press={back}/>
      <View style={[s.row, s.fill]}>
        {width > 440 && <View style={[st.mark, { backgroundColor: c.accent }]}><AppIcon name="code" color={c.onAccent} size={20}/></View>}
        <Text accessibilityRole="header" style={[s.title, { color: c.text }]}>接口文档</Text>
        {width >= 360 && <Text style={[s.mono, { color: c.secondaryText }]}>v{spec.info.version}</Text>}
      </View>
      {columns && <Text selectable style={[s.small, { color: c.secondaryText }]}>{local() ? '本地开发' : '当前服务'} · {origin()}</Text>}
      {Platform.OS === 'web' && <Action label="导出 OpenAPI" icon="fileImport" tone="subtle" press={download}/>}
    </View>
    <View style={[s.fill, { flexDirection: 'row', alignSelf: 'center', width: '100%', maxWidth: 1340 }]}>
      <Index selected={selected} select={op => router.setParams({ operation: op.id })}/>
      {selected ? <Detail op={selected} key={selected.id}/> : columns && <View style={[s.fill, { justifyContent: 'center', alignItems: 'center' }]}>
        <Hint>未找到该接口，请从目录中选择。</Hint>
      </View>}
    </View>
  </View>;
}

const st = StyleSheet.create({
  bar: { minHeight: 64, borderBottomWidth: StyleSheet.hairlineWidth, paddingRight: 14, paddingLeft: 6 },
  mark: { width: 34, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center', marginRight: 2 },
  index: { flexShrink: 0, paddingTop: 6 },
  section: { paddingHorizontal: 10, minHeight: 44, borderRadius: 6 },
  item: { paddingHorizontal: 10, paddingVertical: 9, borderRadius: 8, minHeight: 52, gap: 11 },
  heading: { fontSize: 25, lineHeight: 35, fontWeight: '700', marginVertical: 16 },
  tab: { justifyContent: 'center', gap: 5, minHeight: 48, borderBottomWidth: 3 },
});
