import AsyncStorage from '@react-native-async-storage/async-storage';
import { reviewLines, saveBranches, type ReviewLine } from '../../modules/jieqi-engine/review';
import { jieqiInitialHash, reviewGame, type Role } from '../../modules/jieqi-engine/rules';
import type { JieqiArchive, Outcome } from '../xiangqi/rooms/protocol';
import { replayJieqiRecord } from './online';

export type Summary = { id: string; saved: number; red: string; black: string; step: number; outcome: Outcome };
type RecordBody = {
  summary: Summary; moves: JieqiArchive['record']['moves']; hash: string; times: (number | null)[]; ai: number[];
  version?: 1 | 2; reviewDeal?: readonly Role[];
};
export type Replay = Pick<RecordBody, 'summary' | 'times' | 'ai'> & {
  lines: ReviewLine[]; simulated: boolean; branchError: boolean; me: string;
};
const library = (me: string) => `jieqi.online.v1.${me}`;
const item = (me: string, id: string) => `${library(me)}.${id}`;
const variations = (me: string, id: string) => `jieqi.variations.v1.${me}.${id}`;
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

function recordBody(archive: JieqiArchive): RecordBody {
  const { gameId: id, players, outcome, step, record, hash } = archive;
  if (!outcome || ![1, 2].includes(record.version) || archive.initialHash !== jieqiInitialHash) throw new Error('无效的揭棋棋谱');
  const summary = { id, saved: Date.now(), red: players.red.nickname, black: players.black.nickname, step, outcome };
  return {
    version: record.version, summary, hash, moves: record.moves, reviewDeal: record.reviewDeal,
    times: archive.moveTimesMs ?? [], ai: archive.aiSteps ?? [],
  };
}

function decode(body: RecordBody) {
  if (!body.summary.outcome || body.summary.step !== body.moves.length) throw new Error('揭棋棋谱不完整');
  const parsed = replayJieqiRecord(body.moves, body.hash, body.version !== 2);
  return { ...parsed, game: reviewGame(parsed.game, body.reviewDeal) };
}

/** Only finished records enter the library. Credentials, live state and move snapshots are never stored. */
export function saveJieqiArchive(archive: JieqiArchive, me: string) {
  const save = pending.then(async () => {
    if (!me) throw new Error('缺少棋谱所属账号');
    const body = recordBody(archive);
    const { id } = body.summary;
    const rows = await readIndex(me);
    if (rows.some(row => row.id === id)) return;
    const { moves, hash } = decode(body);
    await AsyncStorage.setItem(item(me, id), JSON.stringify({ ...body, version: 2, moves, hash }));
    await AsyncStorage.setItem(library(me), JSON.stringify([body.summary, ...rows]));
  });
  pending = save.catch(() => {});
  return save;
}

/** Keep the original game immutable. Variations never go to the room service or the local two-player slot. */
export function saveJieqiBranches(replay: Replay, lines: readonly ReviewLine[]) {
  const save = pending.then(() => AsyncStorage.setItem(variations(replay.me, replay.summary.id), JSON.stringify(saveBranches(lines))));
  pending = save.catch(() => {});
  return save;
}

export async function loadJieqiArchive(me: string, id: string, archive?: JieqiArchive): Promise<Replay> {
  await pending;
  if (!me || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('无效的棋谱编号');
  const raw = archive ? null : await AsyncStorage.getItem(item(me, id));
  if (!archive && !raw) throw new Error('本机未找到该局棋谱');
  const body: RecordBody = archive ? recordBody(archive) : JSON.parse(raw!);
  if (body.summary.id !== id) throw new Error('棋谱编号不符');
  const { game } = decode(body);
  const { summary, times, ai } = body;
  let lines: ReviewLine[];
  let branchError = false;
  try {
    const data = await AsyncStorage.getItem(variations(me, id));
    lines = reviewLines(game, data ? JSON.parse(data) : []);
  } catch {
    lines = reviewLines(game);
    branchError = true;
  }
  return { me, summary, times, ai, lines, simulated: !body.reviewDeal, branchError };
}
