import AsyncStorage from '@react-native-async-storage/async-storage';
import { createPublicGame, jieqiInitialHash, publicHash, replayPublicMove, type PublicGame } from '../../modules/jieqi-engine/rules';
import type { JieqiArchive, Outcome } from '../xiangqi/rooms/protocol';
import { square } from './online';

export type Summary = { id: string; saved: number; red: string; black: string; step: number; outcome: Outcome };
type RecordBody = { summary: Summary; moves: JieqiArchive['record']['moves']; hash: string; times: (number | null)[]; ai: number[] };
export type Replay = Omit<RecordBody, 'moves' | 'hash'> & { game: PublicGame };
const library = (me: string) => `jieqi.online.v1.${me}`;
const item = (me: string, id: string) => `${library(me)}.${id}`;
let pending = Promise.resolve();

async function readIndex(me: string): Promise<Summary[]> {
  const raw = await AsyncStorage.getItem(library(me));
  if (!raw) return [];
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows)) throw new Error('无法读取揭棋棋谱列表');
  return rows;
}

export async function listJieqiArchives(me: string) {
  await pending;
  return readIndex(me);
}

function replay({ summary, moves, hash, times, ai }: RecordBody): Replay {
  let game = createPublicGame();
  let cursor = jieqiInitialHash;
  if (summary.step !== moves.length) throw new Error('揭棋棋谱不完整');
  for (const { side, from, to, reveals } of moves) {
    const next = side === game.turn && replayPublicMove(game, square(from), square(to), reveals);
    if (!next) throw new Error('揭棋棋谱着法错误');
    game = next;
    cursor = publicHash(game, cursor);
  }
  if (hash !== cursor) throw new Error('揭棋棋谱校验失败');
  return { summary, game, times, ai };
}

/** A separate account-scoped library. Store no session, access token, hidden hand or undo state. */
export function saveJieqiArchive(archive: JieqiArchive, me: string) {
  const save = pending.then(async () => {
    if (!me || !archive.outcome || archive.record.version !== 1 || archive.initialHash !== jieqiInitialHash) throw new Error('无效的揭棋棋谱');
    const { gameId: id, players, outcome, step } = archive;
    const rows = await readIndex(me);
    if (rows.some(row => row.id === id)) return;
    const summary = { id, saved: Date.now(), red: players.red.nickname, black: players.black.nickname, step, outcome };
    const body: RecordBody = {
      summary, hash: archive.hash, times: archive.moveTimesMs ?? [], ai: archive.aiSteps ?? [],
      moves: archive.record.moves.map(({ side, from, to, reveals }) => ({
        side, from, to, reveals: { moving: reveals.moving, captured: reveals.captured },
      })),
    };
    replay(body);
    await AsyncStorage.setItem(item(me, id), JSON.stringify(body));
    await AsyncStorage.setItem(library(me), JSON.stringify([summary, ...rows]));
  });
  pending = save.catch(() => {});
  return save;
}

export async function loadJieqiArchive(me: string, id: string) {
  await pending;
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('无效的棋谱编号');
  const raw = await AsyncStorage.getItem(item(me, id));
  if (!raw) throw new Error('本机未找到该局棋谱');
  return replay(JSON.parse(raw));
}
