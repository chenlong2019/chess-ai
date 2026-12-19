import { Redirect, router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Text, View } from 'react-native';
import { Navigation } from '../xiangqi/MainNavigation';
import { useAppearance } from '../xiangqi/appearance';
import { useAppAccess } from './AppAccess';
import { adminRequest, type Admin } from './api';
import { Action, PrivateContent, s } from './NativeControls';
import { Unlock } from './NativeForms';
import { Workspace } from './NativeWorkspace';

function Session({ admin }: { admin: Admin }) {
  const c = useAppearance();
  const { expire, logout, refresh } = useAppAccess()!;
  const [gate, setGate] = useState<'open' | 'hidden' | 'checking' | 'retry'>('checking');
  const [revision, retry] = useState(0);
  const expired = useCallback(() => expire(admin), [admin, expire]);
  useEffect(() => {
    let request: AbortController | undefined;
    let hidden = AppState.currentState === 'background';
    async function check(restore = false) {
      if (hidden || request) return;
      const controller = new AbortController();
      request = controller;
      try {
        // A valid bearer on its own must not restore another player's workspace.
        const [result, account] = await Promise.all([
          adminRequest<Admin | { authenticated: false }>('session', { admin, signal: controller.signal }),
          admin.mustChangePassword ? null : refresh(),
        ]);
        if (controller.signal.aborted) return;
        if (
          !result.authenticated ||
          result.scope !== admin.scope ||
          result.username !== admin.username ||
          result.mustChangePassword !== admin.mustChangePassword ||
          (!admin.mustChangePassword && account?.username !== admin.username)
        )
          expired();
        else setGate('open');
      } catch {
        if (restore && !controller.signal.aborted) setGate('retry');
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
        setGate('checking');
        void check(true);
      }
    });
    if (!hidden) void check(true);
    const timer = setInterval(() => void check(), 30000);
    return () => {
      request?.abort();
      subscription.remove();
      clearInterval(timer);
    };
  }, [admin, expired, refresh, revision]);
  if (gate !== 'open')
    return (
      <View style={[s.flex, s.center, { gap: 12 }]}>
        {gate === 'retry' ? (
          <>
            <Text style={{ color: c.text }}>无法验证管理会话，请检查网络</Text>
            <Action
              label="重新验证"
              tone="tint"
              press={() => {
                setGate('checking');
                retry((n) => n + 1);
              }}
            />
          </>
        ) : (
          <ActivityIndicator color={c.accent} />
        )}
      </View>
    );
  return (
    <Workspace
      admin={admin}
      expired={expired}
      logout={async () => {
        await logout();
        router.replace('/login?next=/profile&notice=logged-out');
      }}
    />
  );
}

export default function AdminScreen() {
  const c = useAppearance();
  const { access, restoring } = useAppAccess()!;
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  if (!focused) return null;
  if (restoring && !access) return <ActivityIndicator style={s.flex} color={c.accent} />;
  if (!access) return <Redirect href="/profile" />;
  return (
    <View style={[s.flex, { backgroundColor: c.bg }]}>
      <PrivateContent>
        {access.admin ? (
          <Session key={access.admin.scope} admin={access.admin} />
        ) : (
          <Unlock key={access.username} username={access.username} />
        )}
      </PrivateContent>
      {!access.admin?.mustChangePassword && <Navigation />}
    </View>
  );
}
