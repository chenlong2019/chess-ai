import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { Sheet } from '../xiangqi/render/Sheet';
import { useWindowLayout } from '../xiangqi/windowLayout';
import { common, Favorite, Header, Highlight, openArticle, Tool } from './Controls';
import { Content } from './Content';
import { ApiEntry } from './api/Entry';
import { byId, isDraft, sectionNumber, type Article } from './library';

function Contents({ doc, index, go, close }: { doc: Article; index: number; go: (i: number) => void; close?: () => void }) {
  const c = useAppearance();
  const scroller = useRef<ScrollViewInstance>(null);
  const positions = useRef<number[]>([]);
  function showSelection() {
    const top = positions.current[index];
    if (top !== undefined) scroller.current?.scrollTo({ y: Math.max(0, top - 112), animated: false });
  }
  useEffect(() => {
    const frame = requestAnimationFrame(showSelection);
    return () => cancelAnimationFrame(frame);
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <View style={[common.row, { paddingLeft: 20, paddingRight: 8, minHeight: 58 }]}>
      <Text accessibilityRole="header" style={[common.subtitle, common.flex, { color: c.text }]}>章节目录 · {doc.sections.length}</Text>
      {close && <Tool label="关闭目录" icon="close" press={close}/>}
    </View>
    <ScrollView ref={scroller} style={{ flexShrink: 1 }} onContentSizeChange={showSelection}
      contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 24, gap: 2 }}>
      {doc.sections.map(({ title }, i) => <Pressable key={i} accessibilityRole="button" accessibilityLabel={title}
        testID={`chapter-${i + 1}`} accessibilityState={{ selected: i === index }} onPress={() => go(i)}
        onLayout={e => { positions.current[i] = e.nativeEvent.layout.y; }}
        style={({ pressed }) => [styles.chapterRow, (pressed || i === index) && { backgroundColor: c.tint }]}>
        <Text style={[styles.chapterLabel, { color: i === index ? c.accent : c.secondaryText, fontWeight: i === index ? '600' : '400' }]}>
          {title}
        </Text>
      </Pressable>)}
    </ScrollView>
  </>;
}

function Reader({ doc, index, term }: { doc: Article; index: number; term: string }) {
  const c = useAppearance();
  const { columns } = useWindowLayout();
  const [visible, setVisible] = useState(false);
  const scroller = useRef<ScrollViewInstance>(null);
  const section = doc.sections[index];
  const total = doc.sections.length;
  const wide = columns && total > 1;
  function top() { scroller.current?.scrollTo({ y: 0, animated: false }); }
  function go(i: number) {
    setVisible(false);
    if (i === index) top();
    else router.setParams({ section: String(i + 1) });
  }
  return <View style={[common.flex, { backgroundColor: c.surface }]} testID="docs-reader">
    <Header title={doc.title} reader>
      {doc.category === 'API 参考' && <ApiEntry article={doc.id} operation={section.operation}/>}
      <Favorite doc={doc}/>
    </Header>
    <View style={[common.frame, common.flex, { flexDirection: 'row' }]}>
      {wide && <View style={[styles.sidebar, { borderRightColor: c.separator }]}>
        <Contents doc={doc} index={index} go={go}/>
      </View>}
      <View style={common.flex}>
        <ScrollView key={index} ref={scroller} testID="docs-content" style={common.flex}
          contentContainerStyle={[styles.page, columns && styles.desktop]}>
          <View style={[common.row, { gap: 10, flexWrap: 'wrap' }]}>
            <Text style={[common.subtitle, { color: c.accent }]}>{doc.category}</Text>
            {isDraft(doc) && <Text style={[common.small, { color: c.secondaryText }]}>设计稿 · 以当前实现为准</Text>}
          </View>
          {index === 0 && <>
            <Text selectable accessibilityRole="header" style={[styles.title, columns && { fontSize: 28, lineHeight: 40 }, { color: c.text }]}>
              <Highlight text={doc.title} term={term}/>
            </Text>
            <Content blocks={doc.intro} term={term}/>
          </>}
          {section.title !== '正文' && <Text selectable accessibilityRole="header" style={[styles.section, { color: c.text }]}>
            <Highlight text={section.title} term={term}/>
          </Text>}
          <Content blocks={section.blocks} term={term}/>
          {!!doc.related.length && <View style={[styles.related, { borderTopColor: c.separator }]}>
            <Text style={[common.small, { color: c.secondaryText }]}>相关文档</Text>
            {doc.related.map(id => <Pressable accessibilityRole="link" key={id} onPress={() => openArticle(id)}
              style={[common.row, { minHeight: 44, gap: 8 }]}>
              <AppIcon name="book" color={c.accent} size={17}/>
              <Text style={[common.subtitle, common.flex, { color: c.accent }]}>{byId.get(id)?.title}</Text>
              <AppIcon name="chevron" size={16} color={c.accent}/>
            </Pressable>)}
          </View>}
        </ScrollView>
        {total > 1 && <View style={[common.row, styles.footer, { borderTopColor: c.separator }]}>
          <Tool label="上一章" icon="back" disabled={index === 0} press={() => go(index - 1)}/>
          {wide ? <Text style={[common.subtitle, common.flex, { textAlign: 'center', color: c.secondaryText }]}>{index + 1} / {total}</Text>
            : <Pressable accessibilityRole="button" accessibilityLabel="打开目录" onPress={() => setVisible(true)}
              style={[common.action, common.flex]}>
              <AppIcon name="menu" size={16} color={c.accent}/>
              <Text style={[common.subtitle, { color: c.accent }]}>目录 · {index + 1} / {total}</Text>
            </Pressable>}
          <Tool label="下一章" icon="chevron" disabled={index + 1 === total} press={() => go(index + 1)}/>
          <Tool label="回到顶部" icon="top" press={top}/>
        </View>}
      </View>
    </View>
    {!wide && visible && <Sheet visible onClose={() => setVisible(false)}>
      <Contents doc={doc} index={index} go={go} close={() => setVisible(false)}/>
    </Sheet>}
  </View>;
}

export default function ReaderScreen() {
  const { id, section, q } = useLocalSearchParams<{ id: string; section?: string; q?: string }>();
  const doc = byId.get(id);
  const c = useAppearance();
  if (!doc) return <View style={[common.empty, { backgroundColor: c.surface }]}>
    <AppIcon name="book" size={34} color={c.secondaryText}/>
    <Text accessibilityRole="header" style={[styles.section, { color: c.text }]}>未找到这篇文档</Text>
    <Pressable accessibilityRole="button" onPress={() => router.replace('/docs')} style={common.action}>
      <Text style={[common.subtitle, { color: c.accent }]}>返回文档中心</Text>
    </Pressable>
  </View>;
  return <Reader key={doc.id} doc={doc} index={sectionNumber(section, doc.sections.length)} term={typeof q === 'string' ? q.slice(0, 96) : ''}/>;
}

const styles = StyleSheet.create({
  sidebar: { width: 276, borderRightWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
  chapterRow: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 11, minHeight: 44, justifyContent: 'center' },
  chapterLabel: { fontSize: 15, lineHeight: 23 },
  page: { width: '100%', alignSelf: 'center', maxWidth: 880, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 52, gap: 12 },
  desktop: { paddingHorizontal: 46, paddingTop: 36 },
  title: { fontWeight: '700', fontSize: 23, lineHeight: 33 },
  section: { fontWeight: '700', fontSize: 21, lineHeight: 31, marginTop: 10 },
  related: { marginTop: 22, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 18, gap: 4 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 4, gap: 4 },
});
