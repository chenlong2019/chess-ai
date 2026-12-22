import {
  afterLegalMove, canUndo, createGame, createOpenGame, legalTargets, restoreGame, saveGame, undoMove,
  type Game, type Move, type Side,
} from '../rules.ts';
import { DEFAULT_TIME_MS } from './search.ts';

export const thinkTimes = [200, 500, DEFAULT_TIME_MS] as const;
export type AISettings = { side: Side; timeMs: typeof thinkTimes[number]; open?: true };
export const defaultAI: AISettings = { side: 'red', timeMs: DEFAULT_TIME_MS };

function hasOpeningWin(game: Game, turn: Side) {
  const position = { ...game, turn, keys: [] };
  for (let from = 0; from < game.board.length; from++) {
    for (const to of legalTargets(position, from)) {
      if (afterLegalMove(position, from, to, null).result?.winner === turn) return true;
    }
  }
  return false;
}

export function createAIGame(settings: AISettings, random = Math.random): Game {
  if (!settings.open) return createGame(random);
  // 双方同等筛选，仅在新建人机对局时重洗。算法测试和读档仍能保留一步杀局面。
  for (let attempt = 0; attempt < 16; ++attempt) {
    const game = createOpenGame(random);
    if (!hasOpeningWin(game, 'red') && !hasOpeningWin(game, 'black')) return game;
  }
  // 注入的随机源可能反复给出相同的一步杀，使用已验证的合法排列兜底。
  return createOpenGame(() => 0);
}

export function saveAIMatch(game: Game, { side, timeMs }: AISettings) {
  return JSON.stringify({ side, timeMs, game: saveGame(game) });
}

export function restoreAIMatch(raw: string) {
  const { side, timeMs, game: saved } = JSON.parse(raw);
  const game = typeof saved === 'string' && restoreGame(saved);
  if (!game || (side !== 'red' && side !== 'black') || !thinkTimes.includes(timeMs)) {
    throw new Error('揭棋 AI 对局存档无法读取');
  }
  const ai: AISettings = { side, timeMs, ...(game.open && { open: true }) };
  return game.result ? null : { ai, game };
}

/** 无论对手是否已经应手，都退回玩家上次落子前。执黑时保留 AI 的红方首着。 */
export function canUndoTurn(game: Game, player: Side) {
  return canUndo(game) && game.moves.length > (player === 'red' ? 0 : 1);
}

export function undoTurn(game: Game, player: Side) {
  if (!canUndoTurn(game, player)) return game;
  const back = undoMove(game);
  return back.turn === player ? back : undoMove(back);
}

/** 吃子行和着法列表使用同一个视角。对手吃到的暗子在终局后公开。 */
export function playerMoves(game: Game, player: Side): readonly Move[] {
  if (game.result) return game.moves;
  return game.moves.map(move => move.captured?.wasHidden && move.captured.side === player
    ? { ...move, captured: { side: player, wasHidden: true, kind: 'hidden' } } : move);
}
