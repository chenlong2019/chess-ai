import { useEffect } from 'react';
import type { Input } from '../analysisJobs';
import { reversibleHistory } from '../engine/draw';
import { legalSearchMove } from '../ponder';
import { encode } from '../setup';
import { bansFor } from './board';
import { constrainRoomAITime, defaultRoomAIPreference, requestRoomAIMove, type RoomAIPreference } from './roomAI';
import { clockLeft, type RoomSession, type RoomSnapshot } from './session';

const fallbackPreference = defaultRoomAIPreference();

/** A test-room player drives only their own seat, using the engine selected for this client. */
export function useRoomAI(session: RoomSession | null, snapshot: RoomSnapshot, preference: RoomAIPreference = fallbackPreference) {
  const { board, aiMode } = snapshot;
  const gameId = snapshot.game?.gameId;
  const { engine, timeMs } = preference;
  const active = !!aiMode && !!session?.myTurn;
  useEffect(() => {
    if (!active || !session) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => {
      const state = session.getSnapshot();
      return !signal.aborted && session.myTurn && state.aiMode === aiMode && state.settings.allowAI &&
        state.game?.gameId === gameId && state.board === board;
    };
    const remaining = () => {
      const { game, receivedAt } = session.getSnapshot();
      return clockLeft(game, receivedAt, Date.now()).turn;
    };
    async function play() {
      if (!session || !current()) return;
      try {
        if (board.variant === 'jieqi') {
          if (remaining()) await session.requestJieqiAI();
          return;
        }
        const { turn, history } = board;
        const position = encode(board.pieces);
        const input: Input = {
          board: position, red: turn === 'red', ply: history.length, history: history.map(step => step.hash),
          reversible: reversibleHistory(position, turn, history), banned: Array.from(bansFor(board).keys()),
          book: engine === 'js', timeMs: constrainRoomAITime(timeMs, remaining()),
        };
        const { best } = await requestRoomAIMove(engine, input, signal);
        if (!current() || !remaining()) return;
        const move = legalSearchMove(input, best);
        if (!move) return session.aiFailed();
        await session.move(move.from, move.to, true);
      } catch {
        if (current()) session.aiFailed();
      }
    }
    // Keep automatic replies readable, and leave time to interrupt between plies.
    const timer = setTimeout(() => void play(), Math.min(aiMode === 'auto' ? 600 : 80, remaining() / 4));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, aiMode, board, engine, gameId, session, timeMs]);
  return active || (board.variant === 'jieqi' && !!aiMode && snapshot.submitting && snapshot.side === board.turn);
}
