import AsyncStorage from '@react-native-async-storage/async-storage';
import { positionForAI } from '../../modules/jieqi-engine/ai/engine';
import { restoreAIMatch, saveAIMatch, type AISettings } from '../../modules/jieqi-engine/ai/match';
import { restoreGame, saveGame, undoMove, type Game, type Move } from '../../modules/jieqi-engine/rules';
import { readReport, type AIReply } from './aiReport';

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

function saveWithReport(game: Game, ai: AISettings) {
  const raw = saveAIMatch(game, ai);
  const reply = reportFor(game);
  if (!reply?.analysis) return raw;
  return JSON.stringify({ ...JSON.parse(raw), report: { engine: reply.engine, analysis: reply.analysis } });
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
export function storeLocalGame(game: Game | null, ai?: AISettings) {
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
  const last = saved.game.moves[saved.game.moves.length - 1];
  const report = JSON.parse(raw).report;
  if (last && last.side !== saved.ai.side && (report?.engine === 'C++' || report?.engine === 'TypeScript')) {
    const reply = readReport(report.analysis, positionForAI(undoMove(saved.game)), report.engine);
    if (reply) rememberReply(last, reply);
  }
  return saved;
}
