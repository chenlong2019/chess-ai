import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import type { AccountInfo } from './account.types';
import type { Caps } from './arenaRemote.web';
import { setRecordLibraryScope } from './recordLibrary';
import { roomDestination } from './rooms/protocol';

type Auth = { state: 'checking' | 'authenticated' | 'guest'; account: AccountInfo | null };

export function useAuthGate(path: string, enabled = true) {
  const [auth, setAuth] = useState<Auth>({
    state: Platform.OS === 'web' && enabled ? 'checking' : 'authenticated',
    account: null,
  });
  // Drop the previous identity when leaving the game without unmounting the router on return.
  if (!enabled && auth.account) setAuth({ state: auth.state, account: null });
  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled) return;
    let pending: AbortController | undefined;
    let checked = false;
    function login() {
      setRecordLibraryScope(null);
      setAuth({ state: 'guest', account: null });
      const next = (path === '/rooms' || path === '/rooms/online' || path === '/jieqi/online') && typeof location !== 'undefined'
        ? roomDestination(Object.fromEntries(new URLSearchParams(location.search)), false, path === '/jieqi/online' ? 'jieqi' : 'xiangqi') : path;
      router.replace(`/login?next=${encodeURIComponent(next)}` as never);
    }
    async function check(resuming = false) {
      pending?.abort();
      pending = new AbortController();
      const { signal } = pending;
      try {
        const { request } = await import('./arenaRemote.web');
        if (signal.aborted) return;
        const { data } = await request<Caps>('/capabilities', { signal });
        if (signal.aborted) return;
        if (data?.authenticated !== true) return login();
        checked = true;
        setRecordLibraryScope(data.scope ?? null);
        setAuth({ state: 'authenticated', account: data.account ?? null });
      } catch {
        if (signal.aborted) return;
        // A transient network failure when returning to a game must not close the game.
        if (resuming && checked) setAuth(previous => ({ ...previous, account: null }));
        else login();
      }
    }
    const visible = () => { if (!document.hidden) void check(true); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) void check(true); };
    void check();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', restored);
    return () => {
      pending?.abort();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', restored);
    };
  }, [path, enabled]);
  return auth;
}
