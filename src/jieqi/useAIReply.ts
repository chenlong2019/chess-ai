import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { positionForAI } from '../../modules/jieqi-engine/ai/engine';
import { legalTargets, playMove, type Game, type Move } from '../../modules/jieqi-engine/rules';
import { localAI } from './localAI';
import { rememberReply } from './localSession';

/** 每次思考只绑定一份不可变棋局。失焦、切后台或对局变化时丢弃尚未提交的应手。 */
export function useAIReply(game: Game, timeMs: number | undefined, update: (game: Game, move: Move) => void) {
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
        const reply = await localAI(positionForAI(game), timeMs!, signal);
        if (signal.aborted) return;
        if (reply) {
          next = playMove(game, reply.best.from, reply.best.to);
          if (next) rememberReply(next.move, reply);
        }
      } catch (error) {
        if (__DEV__) console.warn('揭棋 AI 搜索异常', error);
      }
      if (signal.aborted) return;
      // 异常或设备资源不足时仍由本机裁判挑选合法着，避免卡在对手回合。
      for (let from = 0; !next && from < game.board.length; from++) {
        const [to] = legalTargets(game, from);
        if (to !== undefined) next = playMove(game, from, to);
      }
      if (next) update(next.game, next.move);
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
  }, [cancel, game, timeMs, update]));
  return cancel;
}
