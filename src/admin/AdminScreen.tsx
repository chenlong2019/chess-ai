import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native';
import { useAppearance } from '../xiangqi/appearance';
import { adminRequest, type Admin } from './api';
import { Action, PrivateContent, s } from './NativeControls';
import { Login } from './NativeForms';
import { Workspace } from './NativeWorkspace';
import { noSession } from './useConsole';

function Session() {
  const c = useAppearance();
  const [admin, setAdmin] = useState<Admin | null>(null);
  const [notice, setNotice] = useState('');
  const [gate, setGate] = useState<'open' | 'hidden' | 'checking' | 'retry'>('open');
  const [revision, retry] = useState(0);
  const current = useRef<Admin | null>(null);
  const expired = useCallback((message = noSession) => {
    current.current = null;
    setAdmin(null);
    setNotice(message);
    setGate('open');
  }, []);
  useEffect(
    () => () => {
      // On route blur, drop our only in-memory credential even when offline.
      const old = current.current;
      current.current = null;
      if (old) void adminRequest('session', { admin: old, method: 'DELETE' }).catch(() => {});
    },
    [],
  );
  useEffect(() => {
    if (!admin) return;
    const left = Date.parse(admin.expiresAt) - Date.now();
    const timeout = setTimeout(() => expired(), left > 0 ? Math.min(left, 1800000) : 1800000);
    return () => clearTimeout(timeout);
  }, [admin, expired]);
  useEffect(() => {
    if (!admin) return;
    let request: AbortController | undefined;
    let hidden = AppState.currentState === 'background';
    async function check(restore = false) {
      if (hidden || !admin || current.current !== admin || request) return;
      const controller = new AbortController();
      request = controller;
      if (restore) setGate('checking');
      try {
        const result = await adminRequest<Admin | { authenticated: false }>('session', {
          admin,
          signal: controller.signal,
        });
        if (controller.signal.aborted || current.current !== admin) return;
        if (
          !result.authenticated ||
          result.scope !== admin.scope ||
          result.mustChangePassword !== admin.mustChangePassword
        )
          expired();
        else setGate('open');
      } catch {
        if (restore && !controller.signal.aborted && current.current === admin) setGate('retry');
      } finally {
        if (request === controller) request = undefined;
      }
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        hidden = true;
        request?.abort();
        request = undefined;
        setGate('hidden');
      } else if (state === 'active' && hidden) {
        hidden = false;
        void check(true);
      }
    });
    if (hidden) setGate('hidden');
    else if (revision) void check(true);
    const timer = setInterval(() => void check(), 30000);
    return () => {
      request?.abort();
      subscription.remove();
      clearInterval(timer);
    };
  }, [admin, expired, revision]);
  if (!admin)
    return (
      <Login
        notice={notice}
        enter={(profile) => {
          current.current = profile;
          setAdmin(profile);
          setNotice('');
          retry(0);
        }}
      />
    );
  if (gate !== 'open')
    return (
      <View style={[s.flex, s.center, { gap: 12 }]}>
        {gate === 'retry' ? (
          <>
            <Text style={{ color: c.text }}>无法验证管理会话，请检查网络</Text>
            <Action label="重新验证" tone="tint" press={() => retry((n) => n + 1)} />
          </>
        ) : (
          <ActivityIndicator color={c.accent} />
        )}
      </View>
    );
  return <Workspace admin={admin} expired={expired} />;
}

export default function AdminScreen() {
  const c = useAppearance();
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return (
    <View style={[s.flex, { backgroundColor: c.bg }]}>
      <View style={[s.row, styles.nav, { borderBottomColor: c.separator }]}>
        <Action
          icon="back"
          label="返回"
          press={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
        />
        <Text accessibilityRole="header" style={[s.title, { color: c.text }]}>
          管理后台
        </Text>
        <View style={{ width: 70 }} />
      </View>
      {focused && (
        <PrivateContent>
          <Session />
        </PrivateContent>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  nav: { minHeight: 48, paddingHorizontal: 4, borderBottomWidth: StyleSheet.hairlineWidth },
});
