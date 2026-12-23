import type { ComponentProps } from 'react';
import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import {
  Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { Navigation } from '../xiangqi/MainNavigation';
import { useAppearance } from '../xiangqi/appearance';
import { getPieceImage } from '../xiangqi/render/PieceLayer';
import { getBackImage } from './backImages';
import { loadAIGame, loadLocalGame } from './localSession';

type ModeKey = 'online' | 'lan' | 'ai' | 'local' | 'review';
type Mode = {
  key: ModeKey;
  title: string;
  detail: string;
  status: string;
  icon: ComponentProps<typeof AppIcon>['name'];
};

const modes: Mode[] = [
  { key: 'online', title: '联网对弈', detail: '创建或加入房间，与线上棋友对弈', status: '进入大厅', icon: 'globe' },
  { key: 'lan', title: '局域网对弈', detail: '连接同一局域网内的房间服务', status: '即将开放', icon: 'wifi' },
  { key: 'ai', title: 'AI 对战', detail: '正常揭棋或随机全明，查看 AI 候选着法', status: '选择执方', icon: 'cpu' },
  { key: 'local', title: '双人对弈', detail: '两位玩家在同一设备轮流落子', status: '红方先行', icon: 'users' },
  { key: 'review', title: '复盘', detail: '回看 AI 与联网对局，续走或推演变着', status: '查看棋谱', icon: 'history' },
];

export default function JieqiScreen() {
  const palette = useAppearance();
  const { width } = useWindowDimensions();
  const [selected, setSelected] = useState<ModeKey>('local');
  const [plies, setPlies] = useState(0);
  const [aiPlies, setAIPlies] = useState<number | null>(null);
  useFocusEffect(useCallback(() => {
    let active = true;
    loadLocalGame().then(game => { if (active) setPlies(game?.moves.length ?? 0); })
      .catch(() => { if (active) setPlies(0); });
    loadAIGame().then(saved => { if (active) setAIPlies(saved?.game.moves.length ?? null); })
      .catch(() => { if (active) setAIPlies(null); });
    return () => { active = false; };
  }, []));
  function openMode(mode: ModeKey) {
    setSelected(mode);
    if (mode === 'ai') router.push('/jieqi/ai');
    if (mode === 'local') router.push('/jieqi/local');
    if (mode === 'online') router.push('/jieqi/online');
    if (mode === 'review') router.push('/jieqi/review');
  }
  const columns = width >= 900;
  const active = modes.find(item => item.key === selected) ?? modes[0];
  const available = selected !== 'lan';
  const progress = (key: ModeKey) => key === 'ai' ? aiPlies : key === 'local' ? plies || null : null;
  const count = progress(selected);
  const action = count !== null ? '继续上一局' : selected === 'local' ? '开始对弈' : active.status;

  return <View testID="jieqi-page" style={[styles.screen, { backgroundColor: palette.bg }]}>
    <ScrollView contentContainerStyle={[styles.pageContent, columns && styles.expandedPage]} showsVerticalScrollIndicator={false}>
      <View style={[columns ? styles.columns : styles.stack]}>
        <Pressable testID="jieqi-hero" accessibilityRole={available ? 'button' : undefined} accessibilityLabel={available ? action : undefined}
          disabled={!available} onPress={() => openMode(selected)} style={({ pressed }) => [styles.hero, columns && styles.column,
            columns && styles.largeHero, { backgroundColor: palette.hero, opacity: pressed ? 0.9 : 1 }]}>
          <View testID="jieqi-hero-art" pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
            <View style={styles.orbit} />
            <Image accessible={false} source={getBackImage('black', palette.darkBoard)} resizeMode="contain"
              style={[styles.backPiece, columns && styles.largeBackPiece]} />
            <Image accessible={false} source={getPieceImage('red', 'king', palette.darkBoard)} resizeMode="contain"
              style={[styles.frontPiece, columns && styles.largeFrontPiece]} />
          </View>
          <View style={styles.heroCopy}>
            <Text accessibilityRole="header" style={[styles.heroTitle, { color: palette.heroText }]}>揭棋</Text>
            <Text testID="jieqi-hero-detail" style={[styles.heroDetail, { color: palette.heroDetail }]}>{active.title} · {count !== null ? `已走 ${count} 手` : active.status}</Text>
            <View testID="jieqi-hero-status" style={[styles.heroAction, { backgroundColor: palette.heroButton }]}>
              <Text style={[styles.heroActionText, { color: palette.heroButtonText }]}>{action}</Text>
              {available && <AppIcon name="chevron" size={14} color={palette.heroButtonText} />}
            </View>
          </View>
        </Pressable>

        <View accessibilityRole="tablist" accessibilityLabel="揭棋玩法" style={[styles.group, columns && styles.column, { backgroundColor: palette.surface }]}>
          {modes.map((item, index) => {
            const isSelected = selected === item.key;
            return <Pressable key={item.key} accessibilityRole="tab" accessibilityLabel={item.title}
              accessibilityState={{ selected: isSelected }} aria-selected={isSelected}
              onPress={() => openMode(item.key)}
              style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.secondarySurface : palette.surface }]}>
              <View style={[styles.rowIcon, { backgroundColor: isSelected ? palette.accent : palette.tint }]}>
                <AppIcon name={item.icon} color={isSelected ? palette.onAccent : palette.accent} />
              </View>
              <View style={[styles.rowContent, index < modes.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.separator }]}>
                <View style={styles.rowCopy}>
                  <Text style={[styles.rowTitle, { color: palette.text }]}>{item.title}</Text>
                  <Text style={[styles.rowDetail, { color: palette.secondaryText }]}>{progress(item.key) !== null ? `继续上一局 · 已走 ${progress(item.key)} 手` : item.detail}</Text>
                </View>
                <AppIcon name={isSelected && !available ? 'check' : 'chevron'} size={isSelected ? 19 : 16} color={isSelected ? palette.accent : palette.secondaryText} />
              </View>
            </Pressable>;
          })}
        </View>
      </View>
    </ScrollView>
    <Navigation />
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pageContent: { width: '100%', maxWidth: 800, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 20, paddingBottom: 36, gap: 14 },
  expandedPage: { maxWidth: 1024, paddingHorizontal: 32, paddingTop: 24, gap: 20 },
  stack: { gap: 14 },
  columns: { flexDirection: 'row', gap: 24 },
  column: { flex: 1, minWidth: 0 },
  hero: { minHeight: 160, justifyContent: 'center', padding: 22, borderRadius: 22, overflow: 'hidden' },
  largeHero: { minHeight: 200, padding: 28 },
  heroCopy: { zIndex: 1, paddingRight: '35%', alignItems: 'flex-start', gap: 4 },
  heroTitle: { fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: 0 },
  heroDetail: { fontSize: 15, lineHeight: 21, letterSpacing: 0 },
  heroAction: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12, paddingHorizontal: 13, minHeight: 31, borderRadius: 16 },
  heroActionText: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: 0 },
  orbit: { position: 'absolute', right: -28, bottom: -59, width: 214, height: 214, borderRadius: 107, borderColor: 'rgba(255,255,255,0.16)', borderWidth: 1 },
  backPiece: { position: 'absolute', width: 87, height: 87, right: 1, top: 6, transform: [{ rotate: '12deg' }] },
  frontPiece: { position: 'absolute', width: 119, height: 119, right: 33, bottom: 0, transform: [{ rotate: '-11deg' }] },
  largeBackPiece: { width: 110, height: 110, right: 10, top: 'auto', bottom: 96 },
  largeFrontPiece: { width: 145, height: 145, right: 54 },
  group: { borderRadius: 18, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 15 },
  rowIcon: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  rowContent: { flex: 1, alignSelf: 'stretch', minHeight: 72, alignItems: 'center', flexDirection: 'row', paddingVertical: 10, paddingRight: 16, gap: 8 },
  rowCopy: { flex: 1, gap: 3 },
  rowTitle: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: 0 },
  rowDetail: { fontSize: 14, lineHeight: 20, letterSpacing: 0 },
});
