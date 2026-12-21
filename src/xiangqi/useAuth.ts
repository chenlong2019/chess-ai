import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { setRecordLibraryScope } from './recordLibrary';
import { roomDestination } from './rooms/protocol';

type AuthState = 'checking' | 'authenticated' | 'guest';
type Caps = {authenticated?: boolean; scope?: string};

export function useAuthGate(path: string, enabled = true) {
  const [state,setState] = useState<AuthState>(Platform.OS==='web' && enabled ? 'checking' : 'authenticated');
  useEffect(()=>{
    if (Platform.OS !== 'web' || !enabled) return;
    let alive = true;
    function login() {
      if (!alive) return;
      setRecordLibraryScope(null);
      setState('guest');
      const next = (path === '/rooms' || path === '/rooms/online' || path === '/jieqi/online') && typeof location !== 'undefined'
        ? roomDestination(Object.fromEntries(new URLSearchParams(location.search)), false, path === '/jieqi/online' ? 'jieqi' : 'xiangqi') : path;
      router.replace(`/login?next=${encodeURIComponent(next)}` as never);
    }
    void import('./arenaRemote.web').then(({request})=>request<Caps>('/capabilities'))
      .then(({data})=>{
        if(!alive) return;
        if (!data?.authenticated) return login();
        setRecordLibraryScope(data.scope ?? null);
        setState('authenticated');
      })
      .catch(login);
    return ()=>{alive=false;};
  },[path,enabled]);
  return state;
}
