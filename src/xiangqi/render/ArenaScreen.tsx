import { router, useFocusEffect } from 'expo-router';
import { Directory, File, Paths } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { arenaNativeSavePayload, arenaSharePayload } from '../arenaShare';
import { useAppAccess } from '../../admin/AppAccess';
import { insertRecordIfAbsent } from '../recordLibrary';

// The native page owns authentication; the cloud WebView must receive that session.
const origin = process.env.EXPO_PUBLIC_ARENA_ORIGIN ?? 'https://203.195.197.183';
const trusted = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin);

function isCloudUrl(url: string) {
  try {
    const target = new URL(url), allowed = new URL(origin);
    return target.protocol === 'https:' && target.host === allowed.host;
  } catch {
    return false;
  }
}

function isAuthPage(url: string) {
  try {
    const target = new URL(url), allowed = new URL(origin);
    return target.protocol === 'https:' && target.host === allowed.host
      && (target.pathname === '/login' || target.pathname === '/register');
  } catch {
    return false;
  }
}

type AuthState = 'checking' | 'ready' | 'guest' | 'error';

export default function ArenaScreen() {
  const colors = useAppearance();
  const { refresh } = useAppAccess()!;
  const [failed, setFailed] = useState(false);
  const [revision, reload] = useState(0);
  const [authState, setAuthState] = useState<AuthState>('checking');
  const [authMessage, setAuthMessage] = useState('');
  const [webAuthRequired, setWebAuthRequired] = useState(false);
  const sharing = useRef(false);
  const saving = useRef(false);
  const authToken = useRef(0);
  const authTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const uri = `${origin}/arena?client=app&theme=${colors.dark ? 'dark' : 'light'}`;

  const checkAuth = useCallback(() => {
    const token = ++authToken.current;
    if (authTimer.current) clearTimeout(authTimer.current);
    authTimer.current = undefined;
    setAuthState('checking');
    setAuthMessage('');
    setWebAuthRequired(false);
    void refresh().then((account) => {
      if (token !== authToken.current) return;
      if (!account) {
        setAuthState('guest');
        router.replace('/login?next=/arena' as never);
        return;
      }
      // WKWebView copies shared HTTP cookies asynchronously when it is created.
      authTimer.current = setTimeout(() => {
        if (token === authToken.current) setAuthState('ready');
        authTimer.current = undefined;
      }, 120);
    }).catch((error) => {
      if (token !== authToken.current) return;
      setAuthState('error');
      setAuthMessage(error instanceof Error ? error.message : '暂时无法检查登录状态');
    });
    return () => {
      authToken.current += 1;
      if (authTimer.current) clearTimeout(authTimer.current);
      authTimer.current = undefined;
      // The cloud WebView can sign out of the shared game session.
      void refresh().catch(() => {});
    };
  }, [refresh]);

  useFocusEffect(checkAuth);

  function retry() {
    setFailed(false);
    setWebAuthRequired(false);
    reload((value) => value + 1);
  }

  function retryAuth() {
    setFailed(false);
    void checkAuth();
  }

  function reauthenticate() {
    router.replace('/login?next=/arena' as never);
  }

  async function onMessage({ nativeEvent }: WebViewMessageEvent) {
    if (nativeEvent.url !== uri) return;
    const record = arenaNativeSavePayload(nativeEvent.data);
    if (record) {
      if (saving.current) return;
      saving.current = true;
      try {
        const added = await insertRecordIfAbsent(record);
        Alert.alert(added ? '已保存' : '棋谱已存在', added ? '对局已保存到我的棋谱。' : '这局已经在我的棋谱中。');
      } catch {
        Alert.alert('保存失败', '请稍后重试。');
      } finally {
        saving.current = false;
      }
      return;
    }
    if (sharing.current) return;
    const payload = arenaSharePayload(nativeEvent.data);
    if (!payload) return;
    sharing.current = true;
    try {
      const directory = new Directory(Paths.cache, 'arena-exports');
      directory.create({ idempotent: true });
      const file = new File(directory, payload.filename);
      file.create({ overwrite: true });
      await file.write(payload.base64, { encoding: 'base64' });
      await shareAsync(file.uri, { mimeType: payload.mimeType, dialogTitle: '导出云端对弈' });
    } catch {
      Alert.alert('导出失败', '请检查可用空间，或在电脑上登录同一账号导出。');
    } finally {
      sharing.current = false;
    }
  }

  let content;
  if (authState === 'checking') {
    content = <View style={styles.center}>
      <ActivityIndicator color={colors.accent}/>
      <Text style={{ color: colors.secondaryText }}>正在确认登录状态…</Text>
    </View>;
  } else if (authState === 'guest') {
    content = <View style={styles.center}>
      <Text style={{ color: colors.secondaryText }}>正在前往登录…</Text>
    </View>;
  } else if (authState === 'error') {
    content = <View style={styles.center}>
      <Text style={[styles.title, { color: colors.text }]}>无法确认登录状态</Text>
      <Text style={{ color: colors.secondaryText }}>{authMessage || '请检查网络后重试。'}</Text>
      <Pressable accessibilityRole="button" style={[styles.actionButton, { borderColor: colors.separator }]} onPress={retryAuth}>
        <Text style={{ color: colors.accent }}>重试</Text>
      </Pressable>
    </View>;
  } else if (webAuthRequired) {
    content = <View style={styles.center}>
      <Text style={[styles.title, { color: colors.text }]}>登录状态尚未同步</Text>
      <Text style={{ color: colors.secondaryText }}>请重新登录，或稍后重试进入云端页面。</Text>
      <View style={styles.centerActions}>
        <Pressable accessibilityRole="button" style={[styles.actionButton, { borderColor: colors.separator }]} onPress={reauthenticate}>
          <Text style={{ color: colors.accent }}>重新登录</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={[styles.actionButton, { borderColor: colors.separator }]} onPress={retry}>
          <Text style={{ color: colors.accent }}>重试</Text>
        </Pressable>
      </View>
    </View>;
  } else if (failed || !trusted) {
    content = <View style={styles.center}>
      <Text style={[styles.title, { color: colors.text }]}>无法连接云端</Text>
      <Text style={{ color: colors.secondaryText }}>已提交的对弈会继续运行。</Text>
      <Pressable accessibilityRole="button" style={[styles.actionButton, { borderColor: colors.separator }]} onPress={retry}>
        <Text style={{ color: colors.accent }}>重新连接</Text>
      </Pressable>
    </View>;
  } else {
    content = <WebView key={revision} source={{ uri }} style={{ backgroundColor: colors.bg }}
      originWhitelist={[origin]} sharedCookiesEnabled
      onShouldStartLoadWithRequest={(request) => {
        if (!isCloudUrl(request.url)) {
          void Linking.openURL(request.url).catch(() => undefined);
          return false;
        }
        if (isAuthPage(request.url)) {
          setWebAuthRequired(true);
          return false;
        }
        return true;
      }}
      onNavigationStateChange={(state) => {
        if (isAuthPage(state.url)) setWebAuthRequired(true);
      }}
      onMessage={onMessage} onError={() => setFailed(true)}
      onHttpError={({ nativeEvent }) => { if (nativeEvent.url === uri) setFailed(true); }}
      onContentProcessDidTerminate={retry} onRenderProcessGone={() => setFailed(true)}
      allowFileAccess={false} mixedContentMode="never" thirdPartyCookiesEnabled={false}
      startInLoadingState renderLoading={() => <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: colors.bg }]}>
        <ActivityIndicator color={colors.accent}/><Text style={{ color: colors.secondaryText }}>正在连接云端…</Text>
      </View>}/>;
  }

  return <View style={[styles.page, { backgroundColor: colors.bg }]}>
    <View style={[styles.nav, { borderBottomColor: colors.separator }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回首页" style={styles.button}
        onPress={() => router.canGoBack() ? router.back() : router.replace('/')}>
        <AppIcon name="back" color={colors.accent} size={19}/><Text style={{ color: colors.accent }}>返回</Text>
      </Pressable>
      <Text style={[styles.title, { color: colors.text }]}>云端对弈</Text>
      <Pressable accessibilityRole="button" style={styles.button} onPress={retry}>
        <Text style={{ color: colors.accent }}>刷新</Text>
      </Pressable>
    </View>
    {content}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  nav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minWidth: 76, minHeight: 46 },
  title: { fontSize: 17, fontWeight: '600' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 24 },
  centerActions: { flexDirection: 'row', gap: 12 },
  actionButton: { minHeight: 42, minWidth: 88, paddingHorizontal: 16, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
