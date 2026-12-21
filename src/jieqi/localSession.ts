import AsyncStorage from '@react-native-async-storage/async-storage';
import { restoreGame, saveGame, type Game } from '../../modules/jieqi-engine/rules';

// 仅在这台设备保留一盘未完成的揭棋，不接入普通象棋棋谱或云同步。
const key = 'jieqi.local.v1';
let pending = Promise.resolve();

export async function loadLocalGame() {
  await pending;
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return null;
  const game = restoreGame(raw);
  if (!game) throw new Error('揭棋存档无法读取');
  return game.result ? null : game;
}

// 重开传 null 清除旧局。悔到第 0 手仍要保存原底牌，离开再回来也不能重新洗牌。
export function storeLocalGame(game: Game | null) {
  const save = pending.then(() => !game || game.result
    ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, saveGame(game)));
  pending = save.catch(() => {});
  return save;
}
