/**
 * 局域网对弈入口的过渡页。
 *
 * PRD 交付顺序里这一阶段（C）才做 mDNS 自动发现，需要原生模块
 * modules/xiangqi-lan；当前版本先用房间号/邀请链接在局域网内对弈，
 * 这里如实说明，并把用户引导到联网对弈。
 */
import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';

export function LanIntro() {
  const colors = useAppearance();
  const styles = useMemo(() => StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    page: { width: '100%', maxWidth: 640, alignSelf: 'center', padding: 20, gap: 14 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
    title: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
    card: { backgroundColor: colors.surface, borderRadius: 14, padding: 16, gap: 8 },
    body: { fontSize: 14, lineHeight: 22, color: colors.text },
    muted: { fontSize: 13, lineHeight: 20, color: colors.secondaryText },
    primary: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent },
    primaryText: { fontSize: 16, fontWeight: '700', color: colors.onAccent },
    iconButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  }), [colors]);
  return <SafeAreaView style={styles.root}>
    <View style={styles.page}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.iconButton}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
          <AppIcon name="back" color={colors.accent} size={20}/>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>局域网对弈</Text>
      </View>
      <View style={styles.card}>
        <Text style={styles.body}>同一 WiFi 下的自动发现还没开放。</Text>
        <Text style={styles.muted}>
          现在用「联网对弈」就能在局域网里下：一处运行房间服务（npm run rooms:serve），
          双方打开同一页面，房主建房后把 6 位房间号或邀请链接发给对手即可。
        </Text>
        <Text style={styles.muted}>自动发现需要原生模块（iOS 的 NWListener / Android 的 NsdManager），会在下一个版本接入。</Text>
      </View>
      <Pressable accessibilityRole="button" style={styles.primary} onPress={() => router.replace('/rooms')}>
        <Text style={styles.primaryText}>去联网对弈</Text>
      </Pressable>
    </View>
  </SafeAreaView>;
}
