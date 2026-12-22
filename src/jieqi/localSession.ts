import AsyncStorage from '@react-native-async-storage/async-storage';
import { positionForAI } from '../../modules/jieqi-engine/ai/engine';
import { restoreAIMatch, saveAIMatch, type AISettings } from '../../modules/jieqi-engine/ai/match';
import { restoreGame, saveGame, undoMove, type Game, type Move, type Side } from '../../modules/jieqi-engine/rules';
import { readReport, type AIReply } from './aiReport';

export type AISides = Readonly<Record<Side, boolean>>;
export type LocalAISettings = AISettings & { controls?: AISides; paused?: boolean };

// side 始终记录开局视角。未修改过设置的对局和旧存档默认由对方 AI 走棋。
export function aiSides({ side, controls }: LocalAISettings): AISides {
  return controls ?? { red: side === 'black', black: side === 'red' };
}

// 两种本机对局各保留一盘，串行写入，避免快速悔棋和重开时旧存档覆盖新进度。
const key = 'jieqi.local.v1';
const aiKey = 'jieqi.ai.v1';
let pending = Promise.resolve();

// 按实走对象关联报告，悔棋后仍能找到保留那一手的分析。只将最后一手随局面写入存档。
const reports = new WeakMap<Move, AIReply>();
export function rememberReply(move: Move, reply: AIReply) {
  if (move.from === reply.best.from && move.to === reply.best.to) reports.set(move, reply);
}

export function reportFor(game: Game) {
  return reports.get(game.moves[game.moves.length - 1]);
}

function saveWithReport(game: Game, ai: LocalAISettings) {
  const raw = saveAIMatch(game, ai);
  const reply = reportFor(game);
  if (!ai.controls && !reply?.analysis) return raw;
  const report = reply?.analysis ? { engine: reply.engine, analysis: reply.analysis } : undefined;
  return JSON.stringify({ ...JSON.parse(raw), controls: ai.controls, paused: ai.paused || undefined, report });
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
  const save = pending.then(() => !game || game.result
    ? AsyncStorage.removeItem(slot) : AsyncStorage.setItem(slot, ai ? saveWithReport(game, ai) : saveGame(game)));
  pending = save.catch(() => {});
  return save;
}

export async function loadAIGame() {
  await pending;
  const raw = await AsyncStorage.getItem(aiKey);
  if (!raw) return null;
  const saved = restoreAIMatch(raw);
  if (!saved) return null;
  const { controls, paused, report } = JSON.parse(raw);
  const ai: LocalAISettings = saved.ai;
  if (typeof controls?.red === 'boolean' && typeof controls?.black === 'boolean') {
    ai.controls = { red: controls.red, black: controls.black };
    ai.paused = controls.red && controls.black && paused === true;
  }
  const last = saved.game.moves.at(-1);
  if (last && (report?.engine === 'C++' || report?.engine === 'TypeScript')) {
    const reply = readReport(report.analysis, positionForAI(undoMove(saved.game)), report.engine);
    if (reply) rememberReply(last, reply);
  }
  return { game: saved.game, ai };
}
