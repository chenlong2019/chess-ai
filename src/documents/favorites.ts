import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';
import { byId } from './library';

const key = 'xiangqi.docs.favorites.v1';
const listeners = new Set<() => void>();
let state = { saved: new Set<string>(), ready: false, error: false };
let loading: Promise<void> | undefined;
let writing = Promise.resolve();
function publish(saved: Set<string>, error = false) {
  state = { saved, ready: true, error };
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const snapshot = () => state;

export function useFavorites() {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    loading ??= AsyncStorage.getItem(key).then(value => {
      const ids = JSON.parse(value ?? '[]');
      publish(new Set(Array.isArray(ids) ? ids.filter(id => byId.has(id)) : []));
    }).catch(() => publish(new Set(), true));
  }, []);
  return current;
}

export function toggleFavorite(id: string) {
  if (!state.ready || !byId.has(id)) return;
  const saved = new Set(state.saved);
  if (saved.has(id)) saved.delete(id);
  else saved.add(id);
  publish(saved);
  writing = writing.then(() => AsyncStorage.setItem(key, JSON.stringify([...saved])))
    .catch(() => { if (state.saved === saved) publish(saved, true); });
}
