import AsyncStorage from '@react-native-async-storage/async-storage';
import { reviewLines, saveBranches, type ReviewLine } from '../../modules/jieqi-engine/review';
import { jieqiInitialHash, restoreGame, reviewGame, saveGame, type Game, type Result, type Role, type Side } from '../../modules/jieqi-engine/rules';
import { getRecordLibraryScope } from '../xiangqi/recordLibrary';
import type { JieqiArchive, Outcome } from '../xiangqi/rooms/protocol';
import { createUuid } from '../xiangqi/uuid';
import { aiSides, aiTurns, type LocalAISettings } from './localSession';
import { replayJieqiRecord } from './online';

type GameInfo = { id: string; saved: number; red: string; black: string; step: number };
type AISummary = GameInfo & { localAI: { side: Side; open: boolean }; outcome: Result };
export type Summary = AISummary | (GameInfo & { localAI?: never; outcome: Outcome });
type RecordBody = {
  summary: Summary; moves: JieqiArchive['record']['moves']; hash: string; times: (number | null)[]; ai: number[];
  version?: 1 | 2; reviewDeal?: readonly Role[];
};
type ReplayInfo = Pick<RecordBody, 'summary' | 'times' | 'ai'>;
type AIRecord = ReplayInfo & { game: string };
export type Replay = ReplayInfo & {
  lines: ReviewLine[]; simulated: boolean; branchError: boolean; me: string; temporary?: boolean;
};
const library = (me: string) => `jieqi.online.v1.${me}`;
const aiLibrary = (scope: string) => `jieqi.ai.archive.v1.${scope ? `user.${scope}` : 'local'}`;
const item = (key: string, id: string) => `${key}.${id}`;
const variations = (me: string, id: string) => `jieqi.variations.v1.${me}.${id}`;
let pending = Promise.resolve();

function enqueue(write: () => Promise<void>) {
  const save = pending.then(write);
  pending = save.catch(() => {});
  return save;
}

function validSummary(row: Summary) {
  if (!row || typeof row.id !== 'string' || !Number.isFinite(row.saved) || !Number.isInteger(row.step) || row.step < 0 ||
      typeof row.red !== 'string' || typeof row.black !== 'string' || typeof row.outcome?.reason !== 'string') return false;
  return row.localAI ? (row.localAI.side === 'red' || row.localAI.side === 'black') && typeof row.localAI.open === 'boolean'
    : typeof row.outcome.result === 'string';
}

async function readIndex(key: string): Promise<Summary[]> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return [];
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || !rows.every(validSummary)) throw new Error('无法读取揭棋棋谱列表');
  return rows;
}

export async function listJieqiArchives(me: string) {
  await pending;
  return readIndex(library(me));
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
  return enqueue(async () => {
    if (!me) throw new Error('缺少棋谱所属账号');
    const body = recordBody(archive);
    const { id } = body.summary;
    const rows = await readIndex(library(me));
    if (rows.some(row => row.id === id)) return;
    const { moves, hash } = decode(body);
    await AsyncStorage.setItem(item(library(me), id), JSON.stringify({ ...body, version: 2, moves, hash }));
    await AsyncStorage.setItem(library(me), JSON.stringify([body.summary, ...rows]));
  });
}

/** Keep the original game immutable. Variations never go to the room service or the local two-player slot. */
export function saveJieqiBranches(replay: Replay, lines: readonly ReviewLine[]) {
  return enqueue(() => AsyncStorage.setItem(variations(replay.me, replay.summary.id), JSON.stringify(saveBranches(lines))));
}

export async function loadJieqiArchive(me: string, id: string, archive?: JieqiArchive): Promise<Replay> {
  await pending;
  if (!me || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('无效的棋谱编号');
  const raw = archive ? null : await AsyncStorage.getItem(item(library(me), id));
  if (!archive && !raw) throw new Error('本机未找到该局棋谱');
  const body: RecordBody = archive ? recordBody(archive) : JSON.parse(raw!);
  if (body.summary.id !== id) throw new Error('棋谱编号不符');
  const { game } = decode(body);
  return withBranches(me, body, game, !body.reviewDeal);
}

async function withBranches(me: string, { summary, times, ai }: ReplayInfo, game: Game, simulated: boolean): Promise<Replay> {
  let lines: ReviewLine[];
  let branchError = false;
  try {
    const data = await AsyncStorage.getItem(variations(me, summary.id));
    lines = reviewLines(game, data ? JSON.parse(data) : []);
  } catch {
    lines = reviewLines(game);
    branchError = true;
  }
  return { me, summary, times, ai, lines, simulated, branchError };
}

// Only the latest unsaved finish is retained, so a full device can still open the result immediately.
let temporary: { key: string; record: AIRecord } | undefined;

/** A local game has its own original deal, including random face-up starts. It never goes through room replay. */
export function archiveAIGame(game: Game, settings: LocalAISettings) {
  if (!game.result) throw new Error('AI 对局尚未结束');
  const id = `ai-${createUuid()}`;
  const sides = aiSides(settings);
  const summary: AISummary = {
    id, saved: Date.now(), step: game.moves.length, outcome: game.result,
    red: sides.red ? '红方 AI' : '红方玩家', black: sides.black ? '黑方 AI' : '黑方玩家',
    localAI: { side: settings.side, open: !!game.open },
  };
  const turns = aiTurns(game);
  const times = Array<number | null>(summary.step).fill(null);
  for (const [ply, elapsed] of turns) times[ply - 1] = elapsed;
  const record: AIRecord = { summary, game: saveGame(game), times, ai: turns.map(([ply]) => ply) };
  const owner = getRecordLibraryScope();
  const saved = enqueue(async () => {
    const key = aiLibrary(await owner);
    try {
      const rows = await readIndex(key);
      await AsyncStorage.setItem(item(key, id), JSON.stringify(record));
      try {
        await AsyncStorage.setItem(key, JSON.stringify([summary, ...rows]));
      } catch (error) {
        // A full store must not accumulate unreachable records on each new finish.
        await AsyncStorage.removeItem(item(key, id)).catch(() => {});
        throw error;
      }
      temporary = undefined;
    } catch (error) {
      temporary = { key, record };
      throw error;
    }
  });
  return { id, saved };
}

export async function listAIArchives() {
  await pending;
  return readIndex(aiLibrary(await getRecordLibraryScope()));
}

export async function loadAIArchive(id: string): Promise<Replay> {
  if (!/^ai-[a-f0-9-]{36}$/i.test(id)) throw new Error('无效的 AI 棋谱编号');
  await pending;
  const key = aiLibrary(await getRecordLibraryScope());
  const fallback = temporary?.key === key && temporary.record.summary.id === id ? temporary.record : null;
  const raw = fallback ? null : await AsyncStorage.getItem(item(key, id));
  if (!fallback && !raw) throw new Error('本机未找到该局棋谱');
  const record: AIRecord = fallback ?? JSON.parse(raw!);
  const { summary, times, ai } = record;
  const game = restoreGame(record.game);
  if (!game?.result || !validSummary(summary) || summary.id !== id || !summary.localAI || summary.step !== game.moves.length ||
      summary.localAI.open !== !!game.open || summary.outcome.reason !== game.result.reason || summary.outcome.winner !== game.result.winner ||
      !Array.isArray(times) || times.length !== summary.step || times.some(ms => ms !== null && (!Number.isFinite(ms) || ms < 0)) ||
      !Array.isArray(ai) || ai.some((ply, i) => !Number.isInteger(ply) || ply <= (ai[i - 1] ?? 0) || ply > summary.step)) {
    throw new Error('AI 棋谱与实战结果不符');
  }
  if (fallback) return { me: key, summary, times, ai, lines: reviewLines(game), simulated: false, branchError: false, temporary: true };
  return withBranches(key, record, game, false);
}
