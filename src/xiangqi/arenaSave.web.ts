import { arenaRecord, type ArenaConfig, type ArenaGame } from './arena';
import { insertRecordIfAbsent, loadRecord } from './recordLibrary.web';
import { AI_RECORD_TITLE, type SavedRecord } from './recordLibrary.types';

export function arenaSavedRecord(game: ArenaGame, _config: ArenaConfig): SavedRecord {
  const id = `arena:${game.review.id}`;
  const result = !game.review.recordResult || game.review.recordResult === '*'
    ? '进行中'
    : game.review.recordResult === '1/2-1/2' ? '和棋' : '已结束';
  return {
    id,
    saved: Date.now(),
    title: AI_RECORD_TITLE,
    plies: game.searches.length,
    result,
    body: arenaRecord(game, 'json'),
  };
}

export async function saveArenaGame(game: ArenaGame, config: ArenaConfig) {
  const record = arenaSavedRecord(game, config);
  const bridge = (window as Window & { ReactNativeWebView?: { postMessage: (data: string) => void } }).ReactNativeWebView;
  if (bridge && new URLSearchParams(location.search).get('client') === 'app') {
    bridge.postMessage(JSON.stringify({ type: 'arena-save', record }));
    return 'native' as const;
  }
  if (await loadRecord(record.id)) return 'exists' as const;
  return (await insertRecordIfAbsent(record)) ? 'saved' as const : 'exists' as const;
}
