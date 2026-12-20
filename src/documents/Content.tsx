import { useEffect, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAppearance } from '../xiangqi/appearance';
import { copyText } from '../xiangqi/clipboard';
import { common, Highlight, Tool } from './Controls';
import type { Block } from './library';

const illustrations = {
  'room-entry.png': require('./generated/room-entry.png'),
  'lan-rooms.png': require('./generated/lan-rooms.png'),
};

function Illustration({ block }: { block: Extract<Block, { type: 'image' }> }) {
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(0);
  const imageWidth = expanded ? Math.max(width, 1010) : width;
  const c = useAppearance();
  return <View onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <ScrollView horizontal nestedScrollEnabled>
      <Pressable accessibilityLabel={block.text} accessibilityRole="button" accessibilityState={{ expanded }}
        onPress={() => setExpanded(value => !value)}>
        <Image source={illustrations[block.name]} accessibilityLabel={block.text} resizeMode="contain" testID={`image-${block.name}`}
          style={{ width: imageWidth, height: imageWidth * 1320 / 2020 }}/>
      </Pressable>
    </ScrollView>
    <Pressable accessibilityRole="button" onPress={() => setExpanded(value => !value)}
      style={[common.action, { alignSelf: 'flex-end' }]}>
      <Text style={[common.small, { color: c.accent }]}>{expanded ? '适应页面' : '放大查看'}</Text>
    </Pressable>
  </View>;
}

function Code({ text, lang, term }: { text: string; lang: string; term: string }) {
  const c = useAppearance();
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    const ok = await copyText(text).catch(() => false);
    setStatus(ok ? '已复制' : '复制失败，请手动选择');
  }
  return <View style={[styles.block, { backgroundColor: c.bg, borderColor: c.separator }]}>
    <View style={[common.row, { paddingLeft: 14, paddingRight: 4, gap: 8 }]}>
      <Text style={[common.flex, styles.lang, { color: c.secondaryText }]}>{lang.toUpperCase()}</Text>
      <Text accessibilityLiveRegion="polite" style={[common.small, { color: c.secondaryText }]}>{status}</Text>
      <Tool label={lang === 'http' ? '复制接口地址' : '复制代码'} icon={status === '已复制' ? 'check' : 'copy'} press={() => void copy()}/>
    </View>
    <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 16 }}>
      <Text selectable style={[styles.code, { color: c.text }]}><Highlight text={text} term={term}/></Text>
    </ScrollView>
  </View>;
}

function Table({ rows, term }: { rows: string[][]; term: string }) {
  const c = useAppearance();
  const [width, setWidth] = useState(0);
  // Short columns stay compact. Long descriptions wrap inside a horizontally scrollable table.
  const widths = rows[0].map((_, i) => Math.max(84, Math.min(310, ...rows.map(row =>
    26 + (row[i] ?? '').replace(/[^\x20-\x7E]/g, 'aa').length * 8))));
  const extra = Math.max(0, width - widths.reduce((a, b) => a + b, 0)) / widths.length;
  return <View style={[styles.block, { borderColor: c.separator }]}>
    <ScrollView horizontal nestedScrollEnabled onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <View>
        {rows.map((row, i) => <View key={i} style={[styles.tableRow, { backgroundColor: i ? c.surface : c.bg,
          borderTopColor: c.separator, borderTopWidth: i ? StyleSheet.hairlineWidth : 0 }]}>
          {row.map((cell, j) => <Text selectable key={j} style={[styles.cell, { width: widths[j] + extra,
            fontWeight: i ? '400' : '600', color: i ? c.text : c.secondaryText }]}>
            <Highlight text={cell} term={term}/>
          </Text>)}
        </View>)}
      </View>
    </ScrollView>
  </View>;
}

export function Content({ blocks, term }: { blocks: Block[]; term: string }) {
  const c = useAppearance();
  return <>{blocks.map((block, i) => {
    if (block.type === 'image') return <Illustration block={block} key={i}/>;
    if (block.type === 'code') return <Code key={i} lang={block.lang} text={block.text} term={term}/>;
    if (block.type === 'table') return <Table key={i} rows={block.rows} term={term}/>;
    const heading = block.type === 'heading';
    return <Text key={i} selectable accessibilityRole={heading ? 'header' : undefined}
      style={[styles.body, { color: c.text }, heading && styles.heading,
        block.type === 'quote' && [styles.quote, { borderLeftColor: c.accent, backgroundColor: c.bg }]]}>
      <Highlight text={block.text} term={term}/>
    </Text>;
  })}</>;
}

const styles = StyleSheet.create({
  block: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', marginVertical: 4 },
  tableRow: { flexDirection: 'row' },
  cell: { fontSize: 14, lineHeight: 22, paddingVertical: 10, paddingHorizontal: 12 },
  lang: { fontSize: 12, fontWeight: '600' },
  code: { fontFamily: Platform.select({ ios: 'Menlo', web: 'Consolas, monospace', default: 'monospace' }), fontSize: 14, lineHeight: 22 },
  body: { fontSize: 16, lineHeight: 28 },
  heading: { marginTop: 14, fontWeight: '600', fontSize: 18, lineHeight: 28 },
  quote: { borderLeftWidth: 3, paddingHorizontal: 14, paddingVertical: 10 },
});
