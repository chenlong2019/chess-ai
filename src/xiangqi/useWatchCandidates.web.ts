import { useEffect, useState } from 'react';
import type { Input } from './analysisJobs';
import { requestEngineHints } from './analysisEngine';
import type { ArenaGame } from './arena';
import type { CandidateRow } from './candidateMoves';
import { reversibleHistory } from './engine/draw';
import { repetitionBans } from './engine/repetition';
import { encode } from './setup';

function analysisInput(game: ArenaGame, ply: number): Input {
  const { review } = game;
  const history = review.history.slice(0, ply);
  const position = review.history[ply] ?? review;
  const board = review.history[ply]?.before ?? history.at(-1)?.after ?? encode(position.pieces);
  return {
    board, red: position.turn === 'red', ply, book: false, timeMs: 800,
    banned: [...repetitionBans(history, position.pieces, board, position.turn).keys()],
    history: history.slice(-128).map((step) => step.hash),
    reversible: reversibleHistory(board, position.turn, history),
  };
}

export function useWatchCandidates(game: ArenaGame | undefined, ply: number, enabled: boolean) {
  const key = enabled && game
    ? `${game.review.id}:${ply}:${game.review.history[ply]?.hash.toString() ?? 'root'}`
    : '';
  const [result, setResult] = useState<{ key: string; moves: CandidateRow[]; error: string }>({
    key: '', moves: [], error: '',
  });
  useEffect(() => {
    if (!key || !game) return;
    const controller = new AbortController();
    let alive = true;
    const input = analysisInput(game, ply);
    const update = (moves: CandidateRow[], error = '') => {
      if (alive && !controller.signal.aborted) setResult({ key, moves, error });
    };
    void (async () => {
      try {
        update(await requestEngineHints('pikafish', input, controller.signal));
      } catch {
        if (controller.signal.aborted || !alive) return;
        try {
          update(await requestEngineHints('auto', input, controller.signal));
        } catch (error) {
          update([], error instanceof Error ? error.message : '候选着法计算失败');
        }
      }
    })();
    return () => { alive = false; controller.abort(); };
  }, [key, game, ply]);
  const current = result.key === key ? result : { key, moves: [], error: '' };
  return { moves: current.moves, error: current.error, loading: !!key && !current.moves.length && !current.error };
}
