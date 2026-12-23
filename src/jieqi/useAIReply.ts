import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { playMove, type Game, type Move } from '../../modules/jieqi-engine/rules';
import { searchInput } from './aiSearch';
import type { EngineId } from './engineOptions';
import { localAI } from './localAI';
import { rememberReply } from './localSession';

/** 每次思考只绑定一份不可变棋局。失焦、切后台或对局变化时丢弃尚未提交的应手。 */
export function useAIReply(game: Game, timeMs: number | undefined, engine: EngineId,
  update: (game: Game, move: Move) => void, failed: () => void) {
  const task = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    task.current?.abort();
    task.current = null;
  }, []);
  useFocusEffect(useCallback(() => {
    if (!timeMs || game.result) return;
    async function run(signal: AbortSignal) {
      let next = null;
      try {
        const reply = await localAI(searchInput(game, engine), timeMs!, signal);
        if (signal.aborted) return;
        if (reply) {
          next = playMove(game, reply.best.from, reply.best.to);
          if (next) rememberReply(next.move, reply);
        }
      } catch (error) {
        if (__DEV__) console.warn('揭棋 AI 搜索异常', error);
      }
      if (signal.aborted) return;
      if (next) update(next.game, next.move);
      else failed();
    }
    function sync(state: string) {
      if (state !== 'active') return cancel();
      if (task.current) return;
      task.current = new AbortController();
      void run(task.current.signal);
    }
    const listener = AppState.addEventListener('change', sync);
    sync(AppState.currentState ?? 'active');
    return () => { listener.remove(); cancel(); };
  }, [cancel, engine, failed, game, timeMs, update]));
  return cancel;
}
