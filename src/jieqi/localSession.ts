import AsyncStorage from '@react-native-async-storage/async-storage';
import { positionForAI } from '../../modules/jieqi-engine/ai/engine';
import { restoreAIMatch, saveAIMatch, type AISettings } from '../../modules/jieqi-engine/ai/match';
import { restoreGame, saveGame, undoMove, type Game, type Move, type Side } from '../../modules/jieqi-engine/rules';
import { readReport, readSimulation, type AIReply } from './aiReport';
import { automatic, isSimulation, readEngines, type EnginePair } from './engineOptions';

export type AISides = Readonly<Record<Side, boolean>>;
export type LocalAISettings = AISettings & { controls?: AISides; paused?: boolean; engines?: EnginePair };

// side 始终记录开局视角。未修改过设置的对局和旧存档默认由对方 AI 走棋。
export function aiSides({ side, controls }: LocalAISettings): AISides {
  return controls ?? { red: side === 'black', black: side === 'red' };
}

// 两种本机对局各保留一盘，串行写入，避免快速悔棋和重开时旧存档覆盖新进度。
const key = 'jieqi.local.v1';
const aiKey = 'jieqi.ai.v1';
const engineKey = 'jieqi.ai.engines.v1';
let lastPreferences: string | undefined;
let pending = Promise.resolve();

// 按实走对象关联报告，悔棋后仍能找到保留那一手的分析。只将最后一手随局面写入存档。
const reports = new WeakMap<Move, AIReply>();
// 复盘只需实走的 AI 手数和用时。按着法对象关联，悔棋、换边或手动接管都不会错标。
const timings = new WeakMap<Move, number | null>();
export function rememberReply(move: Move, reply: AIReply) {
  if (move.from !== reply.best.from || move.to !== reply.best.to) return;
  reports.set(move, reply);
  timings.set(move, reply.analysis?.elapsedMs ?? null);
}

export function aiTurns(game: Game) {
  const turns: [number, number | null][] = [];
  game.moves.forEach((move, i) => {
    const elapsed = timings.get(move);
    if (elapsed !== undefined) turns.push([i + 1, elapsed]);
  });
  return turns;
}

export function reportFor(game: Game) {
  return reports.get(game.moves[game.moves.length - 1]);
}

function saveWithReport(game: Game, ai: LocalAISettings) {
  const raw = saveAIMatch(game, ai);
  const reply = reportFor(game);
  const turns = aiTurns(game);
  const engines = ai.engines && (ai.engines.red !== 'auto' || ai.engines.black !== 'auto') ? ai.engines : undefined;
  if (!ai.controls && !turns.length && !engines) return raw;
  const report = reply?.analysis ? { engine: reply.engine, analysis: reply.analysis } : undefined;
  return JSON.stringify({ ...JSON.parse(raw), engines, controls: ai.controls, paused: ai.paused || undefined,
    turns: turns.length ? turns : undefined, report });
}

// Preferences survive the end of a game. An unfinished game always uses its
// own choices, including the original automatic policy for a pre-selector save.
export async function loadEnginePreferences(): Promise<EnginePair> {
  await pending;
  try {
    const raw = await AsyncStorage.getItem(engineKey);
    return raw ? readEngines(JSON.parse(raw)) : automatic;
  } catch { return automatic; }
}

export async function loadLocalGame() {
  await pending;
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return null;
  const game = restoreGame(raw);
  if (!game) throw new Error('揭棋存档无法读取');
  return game.result ? null : game;
}

// 重开传 null 清除旧局。悔到第 0 手仍要保存原底牌，离开再回来也不能重新洗牌。
export function storeLocalGame(game: Game | null, ai?: LocalAISettings) {
  const slot = ai ? aiKey : key;
  const save = pending.then(async () => {
    if (!game || game.result) await AsyncStorage.removeItem(slot);
    else await AsyncStorage.setItem(slot, ai ? saveWithReport(game, ai) : saveGame(game));
    if (ai?.engines) {
      const value = JSON.stringify(ai.engines);
      if (value !== lastPreferences) {
        await AsyncStorage.setItem(engineKey, value);
        lastPreferences = value;
      }
    }
  });
  pending = save.catch(() => {});
  return save;
}

export async function loadAIGame() {
  await pending;
  const raw = await AsyncStorage.getItem(aiKey);
  if (!raw) return null;
  const saved = restoreAIMatch(raw);
  if (!saved) return null;
  const { controls, paused, report, engines, turns } = JSON.parse(raw);
  const ai: LocalAISettings = saved.ai;
  ai.engines = readEngines(engines);
  if (typeof controls?.red === 'boolean' && typeof controls?.black === 'boolean') {
    ai.controls = { red: controls.red, black: controls.black };
    ai.paused = controls.red && controls.black && paused === true;
  }
  if (Array.isArray(turns)) for (const entry of turns) {
    if (!Array.isArray(entry)) continue;
    const [ply, ms] = entry;
    if (Number.isInteger(ply) && ply > 0 && ply <= saved.game.moves.length && (ms === null || (Number.isFinite(ms) && ms >= 0))) {
      timings.set(saved.game.moves[ply - 1], ms);
    }
  }
  const last = saved.game.moves.at(-1);
  if (last && (report?.engine === 'C++' || report?.engine === 'TypeScript')) {
    const previous = undoMove(saved.game);
    const analysis = report.analysis;
    const reply = isSimulation(analysis?.profile) ? readSimulation(analysis, previous, analysis.profile)
      : readReport(analysis, positionForAI(previous), report.engine);
    if (reply && reply.engine === report.engine) rememberReply(last, reply);
  }
  return { game: saved.game, ai };
}
