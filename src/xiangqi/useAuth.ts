import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

type AuthState = 'checking' | 'authenticated' | 'guest';
type Caps = {authenticated?: boolean};

export function useAuthGate(path: string, enabled = true) {
  const [state,setState] = useState<AuthState>(Platform.OS==='web' && enabled ? 'checking' : 'authenticated');
  useEffect(()=>{
    if (Platform.OS !== 'web' || !enabled) return;
    let alive = true;
    void import('./arenaRemote.web').then(({request})=>request<Caps>('/capabilities'))
      .then(({data})=>{if(alive)setState(data?.authenticated ? 'authenticated' : 'guest');})
      .catch(()=>{if(alive)setState('guest');});
    return ()=>{alive=false;};
  },[path,enabled]);
  useEffect(()=>{
    if (enabled && state==='guest') router.replace(`/login?next=${encodeURIComponent(path)}` as never);
  },[enabled,state,path]);
  return state;
}
