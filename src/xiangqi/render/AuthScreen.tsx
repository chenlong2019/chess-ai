import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import type { AccountProfile } from '../account.types';
import { useAppAccess } from '../../admin/AppAccess';
import { pickAvatar } from '../avatarImage';
import { CloudApiError, registerAccount } from '../cloudApi';

type AuthNotice = { type: 'success' | 'error'; title: string; message: string };

function safeDestination(value?: string) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

export function AuthScreen({ mode = 'login' }: { mode?: 'login' | 'register' }) {
  const { next, notice } = useLocalSearchParams<{ next?: string; notice?: string }>();
  const destination = safeDestination(next);
  const { login, refresh } = useAppAccess()!;
  const colors = useAppearance();
  const isRegister = mode === 'register';
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [username, setUsername] = useState('');
  const [nickname, setNickname] = useState('');
  const [avatar, setAvatar] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [redirect, setRedirect] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<AuthNotice | null>(() =>
    notice === 'logged-out' ? { type: 'success', title: '已退出登录', message: '请使用账号重新登录' }
      : notice === 'password-updated' ? { type: 'success', title: '管理员密码已更新', message: '请使用新密码重新登录' }
      : notice === 'registered' ? { type: 'success', title: '注册成功', message: '请使用新账号登录' } : null,
  );
  const passwordRef = useRef<TextInputInstance>(null);
  const confirmRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    let alive = true;
    void refresh()
      .then((profile) => {
        if (!alive) return;
        setAuthenticated(!!profile);
        setAccount(profile);
      })
      .catch(() => {
        if (alive) setAuthenticated(false);
      });
    return () => {
      alive = false;
    };
  }, [mode, refresh]);

  useEffect(() => {
    if (!authNotice) return;
    const timer = setTimeout(() => setAuthNotice(null), authNotice.type === 'error' ? 4500 : 3000);
    return () => clearTimeout(timer);
  }, [authNotice]);

  useEffect(() => {
    if (!redirect) return;
    const timer = setTimeout(() => router.replace(redirect as never), 700);
    return () => clearTimeout(timer);
  }, [redirect]);

  function clearError() {
    if (authNotice?.type === 'error') setAuthNotice(null);
  }

  function switchMode() {
    const nextMode = isRegister ? 'login' : 'register';
    const query = destination !== '/' ? `?next=${encodeURIComponent(destination)}` : '';
    setPassword('');
    setConfirm('');
    setNickname('');
    setAvatar(null);
    setAuthNotice(null);
    router.replace((`/${nextMode}${query}`) as never);
  }

  function validationMessage(name: string, secret: string) {
    if (!name) return '请输入账号';
    if (isRegister && (name.length < 2 || name.length > 32 || /\s/.test(name)))
      return '账号需为 2–32 个不含空格的字符';
    if (!secret) return '请输入密码';
    if (isRegister && (secret.length < 12 || secret.length > 256))
      return '密码长度需为 12–256 个字符';
    if (isRegister && secret !== confirm) return '两次输入的密码不一致';
    return null;
  }

  async function submit() {
    if (busy || redirect || avatarBusy) return;
    const failTitle = isRegister ? '注册失败' : '登录失败';
    const name = username.trim();
    const problem = validationMessage(name, password);
    if (problem) {
      setAuthNotice({ type: 'error', title: failTitle, message: problem });
      return;
    }
    setBusy(true);
    clearError();
    try {
      if (isRegister) await registerAccount(name, password, { nickname: nickname.trim(), avatar });
      else if (await login(name, password)) {
        setPassword('');
        router.replace('/admin');
        return;
      }
      setPassword('');
      setConfirm('');
      const target = isRegister
        ? destination === '/' ? '/login?notice=registered' : `/login?notice=registered&next=${encodeURIComponent(destination)}`
        : destination === '/admin' ? '/profile' : destination;
      setBusy(false);
      setAuthNotice({
        type: 'success',
        title: isRegister ? '注册成功' : '登录成功',
        message: isRegister ? '正在跳转到登录页…' : '正在进入…',
      });
      setRedirect(target);
    } catch (error) {
      setBusy(false);
      const message = error instanceof CloudApiError && error.status === 401
        ? '账号或密码错误，请检查后重试'
        : error instanceof Error ? error.message : '登录状态更新失败';
      setAuthNotice({ type: 'error', title: failTitle, message });
    }
  }

  async function chooseAvatarFile() {
    if (busy || avatarBusy) return;
    setAvatarBusy(true);
    clearError();
    try {
      const chosen = await pickAvatar();
      if (chosen) setAvatar(chosen);
    } catch (error) {
      setAuthNotice({ type: 'error', title: '头像选择失败', message: error instanceof Error ? error.message : '请选择其他图片' });
    } finally {
      setAvatarBusy(false);
    }
  }

  const tone = authNotice?.type === 'error'
    ? {
        background: colors.dark ? '#3A1D22' : '#FFF1F0',
        border: colors.dark ? '#7A2E38' : '#FFC9C4',
        foreground: colors.danger,
      }
    : {
        background: colors.dark ? '#153629' : '#EFFAF3',
        border: colors.dark ? '#2F7758' : '#B9E6C9',
        foreground: colors.dark ? '#65D49A' : '#228456',
      };

  return <View style={[styles.page, { backgroundColor: colors.bg }]}>
    <View style={[styles.nav, { borderBottomColor: colors.separator }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.navButton}
        onPress={() => router.canGoBack() ? router.back() : router.replace('/')}>
        <AppIcon name="back" color={colors.accent} size={19}/><Text style={{ color: colors.accent }}>返回</Text>
      </Pressable>
      <Text style={[styles.navTitle, { color: colors.text }]}>{isRegister ? '注册账号' : '登录账号'}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="文档中心" style={styles.navButton}
        disabled={busy || !!redirect} onPress={() => router.push('/docs')}>
        <AppIcon name="book" color={colors.accent} size={18}/><Text style={{ color: colors.accent }}>文档</Text>
      </Pressable>
    </View>
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.separator }]}>
          <View style={[styles.icon, { backgroundColor: colors.tint }]}>
            <AppIcon name="person" size={26} color={colors.accent}/>
          </View>
          {authenticated === null ? <View style={styles.loading}>
            <ActivityIndicator color={colors.accent}/>
            <Text style={[styles.loadingText, { color: colors.secondaryText }]}>正在检查登录状态…</Text>
          </View> : authenticated ? <>
            <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>已登录</Text>
            <Text style={[styles.description, { color: colors.secondaryText }]}>
              {account ? `当前账号：${account.nickname || account.username}` : '当前账号已登录'}。可以继续使用云端对弈、观战和报告功能。
            </Text>
            {authNotice && <View accessibilityLiveRegion="polite"
              style={[styles.notice, { backgroundColor: tone.background, borderColor: tone.border }]}>
              <AppIcon name={authNotice.type === 'error' ? 'alert' : 'check'} size={20} color={tone.foreground}/>
              <View style={styles.noticeCopy}>
                <Text style={[styles.noticeTitle, { color: tone.foreground }]}>{authNotice.title}</Text>
                <Text style={[styles.noticeBody, { color: tone.foreground }]}>{authNotice.message}</Text>
              </View>
            </View>}
            <Pressable accessibilityRole="button" testID="auth-continue"
              style={({ pressed }) => [styles.primary, { backgroundColor: colors.accent }, pressed && styles.pressed]}
              onPress={() => router.replace(destination as never)}>
              <Text style={[styles.primaryText, { color: colors.onAccent }]}>继续</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={styles.secondary} onPress={() => router.replace('/arena' as never)}>
              <Text style={[styles.secondaryText, { color: colors.accent }]}>打开云端测试</Text>
            </Pressable>
          </> : <>
            <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
              {isRegister ? '注册账号' : '登录账号'}
            </Text>
            <Text style={[styles.description, { color: colors.secondaryText }]}>
              登录后可以创建云端任务、跨设备观战、查看报告和导出棋谱。当前会话暂不设置失效时间。
            </Text>
            <View accessibilityRole="tablist" style={[styles.tabs, { backgroundColor: colors.secondarySurface }]}>
              {(['login', 'register'] as const).map((value) => {
                const selected = mode === value;
                return <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected }}
                  testID={`auth-tab-${value}`}
                  style={[styles.tab, selected && { backgroundColor: colors.surface, borderColor: colors.separator }]}
                  onPress={() => { if (!selected) switchMode(); }}>
                  <Text style={[styles.tabText, { color: selected ? colors.text : colors.secondaryText }, selected && styles.tabTextActive]}>
                    {value === 'login' ? '登录' : '注册'}
                  </Text>
                </Pressable>;
              })}
            </View>
            {authNotice && <View accessibilityLiveRegion={authNotice.type === 'error' ? 'assertive' : 'polite'}
              testID="auth-notice"
              style={[styles.notice, { backgroundColor: tone.background, borderColor: tone.border }]}>
              <AppIcon name={authNotice.type === 'error' ? 'alert' : 'check'} size={20} color={tone.foreground}/>
              <View style={styles.noticeCopy}>
                <Text style={[styles.noticeTitle, { color: tone.foreground }]}>{authNotice.title}</Text>
                <Text style={[styles.noticeBody, { color: tone.foreground }]}>{authNotice.message}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭提示" style={styles.noticeClose}
                onPress={() => setAuthNotice(null)}>
                <Text style={[styles.noticeCloseText, { color: tone.foreground }]}>×</Text>
              </Pressable>
            </View>}
            <View style={styles.form}>
              <View style={styles.field}>
                <Text style={[styles.label, { color: colors.secondaryText }]}>账号</Text>
                <TextInput testID="auth-username" accessibilityLabel="账号" editable={!busy}
                  value={username} onChangeText={(value) => { setUsername(value); clearError(); }}
                  autoCapitalize="none" autoCorrect={false} spellCheck={false}
                  autoComplete="username" textContentType="username"
                  maxLength={isRegister ? 32 : 100} returnKeyType="next"
                  onSubmitEditing={() => passwordRef.current?.focus()}
                  style={[styles.input, { backgroundColor: colors.secondarySurface, borderColor: colors.separator, color: colors.text }]}/>
              </View>
              {isRegister && <>
                <View style={styles.field}>
                  <View style={styles.fieldHeading}>
                    <Text style={[styles.label, { color: colors.secondaryText }]}>昵称</Text>
                    <Text style={[styles.hint, { color: colors.secondaryText }]}>可选，留空自动生成</Text>
                  </View>
                  <TextInput testID="auth-nickname" accessibilityLabel="昵称" editable={!busy}
                    value={nickname} onChangeText={(value) => { setNickname(value); clearError(); }}
                    autoCorrect={false} autoComplete="nickname" maxLength={24} returnKeyType="next"
                    onSubmitEditing={() => passwordRef.current?.focus()}
                    style={[styles.input, { backgroundColor: colors.secondarySurface, borderColor: colors.separator, color: colors.text }]}/>
                </View>
                <View style={styles.field}>
                  <Text style={[styles.label, { color: colors.secondaryText }]}>头像</Text>
                  <View style={styles.avatarRow}>
                    <View style={[styles.avatarPreview, { backgroundColor: colors.tint }]}>
                      {avatar ? <Image source={{ uri: avatar }} style={styles.avatarImage}/>
                        : <AppIcon name="person" size={28} color={colors.accent}/>}
                    </View>
                    <View style={styles.avatarActions}>
                      <Pressable accessibilityRole="button" testID="auth-avatar" disabled={busy || avatarBusy}
                        accessibilityState={{ disabled: busy || avatarBusy, busy: avatarBusy }}
                        onPress={() => void chooseAvatarFile()}
                        style={({ pressed }) => [styles.avatarButton, { borderColor: colors.separator, backgroundColor: colors.secondarySurface },
                          pressed && styles.pressed, (busy || avatarBusy) && styles.disabled]}>
                        {avatarBusy ? <ActivityIndicator size="small" color={colors.accent}/> : null}
                        <Text style={[styles.avatarButtonText, { color: colors.accent }]}>
                          {avatarBusy ? '处理中…' : avatar ? '更换头像' : '选择头像'}
                        </Text>
                      </Pressable>
                      {!!avatar && <Pressable accessibilityRole="button" disabled={busy || avatarBusy} onPress={() => setAvatar(null)}
                        style={styles.avatarDefaultButton}>
                        <Text style={[styles.avatarButtonText, { color: colors.secondaryText }]}>使用默认</Text>
                      </Pressable>}
                    </View>
                  </View>
                  <Text style={[styles.hint, { color: colors.secondaryText }]}>不上传时使用默认头像</Text>
                </View>
              </>}
              <View style={styles.field}>
                <Text style={[styles.label, { color: colors.secondaryText }]}>密码</Text>
                <TextInput ref={passwordRef} testID="auth-password" accessibilityLabel="密码" editable={!busy}
                  value={password} onChangeText={(value) => { setPassword(value); clearError(); }}
                  secureTextEntry autoCapitalize="none" autoCorrect={false}
                  autoComplete={isRegister ? 'new-password' : 'current-password'}
                  textContentType={isRegister ? 'newPassword' : 'password'}
                  maxLength={256} returnKeyType={isRegister ? 'next' : 'done'}
                  onSubmitEditing={() => isRegister ? confirmRef.current?.focus() : void submit()}
                  style={[styles.input, { backgroundColor: colors.secondarySurface, borderColor: colors.separator, color: colors.text }]}/>
              </View>
              {isRegister && <View style={styles.field}>
                <Text style={[styles.label, { color: colors.secondaryText }]}>确认密码</Text>
                <TextInput ref={confirmRef} testID="auth-confirm" accessibilityLabel="确认密码" editable={!busy}
                  value={confirm} onChangeText={(value) => { setConfirm(value); clearError(); }}
                  secureTextEntry autoCapitalize="none" autoCorrect={false}
                  autoComplete="new-password" textContentType="newPassword"
                  maxLength={256} returnKeyType="done" onSubmitEditing={() => void submit()}
                  style={[styles.input, { backgroundColor: colors.secondarySurface, borderColor: colors.separator, color: colors.text }]}/>
              </View>}
              <Pressable accessibilityRole="button" testID="auth-submit" disabled={busy || avatarBusy}
                accessibilityState={{ disabled: busy || avatarBusy, busy: busy || avatarBusy }}
                style={({ pressed }) => [styles.primary, { backgroundColor: colors.accent },
                  (pressed || busy || avatarBusy) && styles.pressed, avatarBusy && styles.disabled]}
                onPress={() => void submit()}>
                {busy && <ActivityIndicator size="small" color={colors.onAccent}/>}
                <Text style={[styles.primaryText, { color: colors.onAccent }]}>
                  {busy ? (isRegister ? '注册中…' : '登录中…') : (isRegister ? '注册' : '登录')}
                </Text>
              </Pressable>
              <Pressable accessibilityRole="button" testID="auth-switch" style={styles.secondary} disabled={busy} onPress={switchMode}>
                <Text style={[styles.secondaryText, { color: colors.accent }]}>
                  {isRegister ? '已有账号？去登录' : '还没有账号？去注册'}
                </Text>
              </Pressable>
            </View>
          </>}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  nav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4 },
  navButton: { minWidth: 76, minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 },
  navTitle: { fontSize: 17, fontWeight: '600' },
  flex: { flex: 1 },
  scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 24 },
  card: { width: '100%', maxWidth: 420, alignSelf: 'center', borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, padding: 22, gap: 16 },
  icon: { width: 52, height: 52, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  heading: { fontSize: 24, fontWeight: '700', lineHeight: 30 },
  description: { fontSize: 14, lineHeight: 21 },
  tabs: { flexDirection: 'row', padding: 3, borderRadius: 12, gap: 3 },
  tab: { flex: 1, minHeight: 40, borderRadius: 9, borderWidth: 1, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  tabText: { fontSize: 15, fontWeight: '500' },
  tabTextActive: { fontWeight: '700' },
  form: { gap: 14 },
  field: { gap: 6 },
  fieldHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  label: { fontSize: 13, fontWeight: '500' },
  hint: { fontSize: 12, lineHeight: 17 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 0, fontSize: 16 },
  avatarRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatarPreview: { width: 56, height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImage: { width: '100%', height: '100%' },
  avatarActions: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  avatarButton: { minHeight: 44, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  avatarButtonText: { fontSize: 14, fontWeight: '600' },
  avatarDefaultButton: { minHeight: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.44 },
  primary: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  primaryText: { fontSize: 16, fontWeight: '700' },
  secondary: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontSize: 15, fontWeight: '600' },
  pressed: { opacity: 0.72 },
  notice: { borderWidth: 1, borderRadius: 12, padding: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  noticeCopy: { flex: 1, gap: 2 },
  noticeTitle: { fontSize: 14, fontWeight: '700' },
  noticeBody: { fontSize: 13, lineHeight: 19 },
  noticeClose: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center', marginTop: -1 },
  noticeCloseText: { fontSize: 20, lineHeight: 22 },
  loading: { minHeight: 160, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { fontSize: 14 },
});
