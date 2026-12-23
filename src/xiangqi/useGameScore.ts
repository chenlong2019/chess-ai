import { useEffect, useMemo, useState } from 'react';
import type { Finish } from '../../modules/xiangqi-commentary/index';
import { hasIndependentScore, requestAnalysisScore, type AnalysisScore } from './analysisEngine';
import type { Input } from './analysisJobs';
import { ponderChildInput, type Game } from './core/position';
import { reversibleHistory } from './engine/draw';
import { liveCommentary, type LivePosition } from './liveCommentary';
import { legalSearchMove } from './ponder';

interface Options {
  position: LivePosition;
  pieces: Game['pieces'];
  rules: number[][];
  bans: Map<number, string>;
  banned: number[];
  paused: boolean;
  delay: number;
  finish?: Finish;
  showScore: boolean;
  enabled: boolean;
}

async function evaluate(input: Input, signal: AbortSignal) {
  const best = await requestAnalysisScore('pikafish', input, signal);
  if (!best || best.depth < 1 || !legalSearchMove(input, best)) throw Error('皮卡鱼未返回可用着法');
  return best;
}

/** One dedicated score search per position, shared with the optional commentary.
 * Neither play nor the candidate scheduler is interrupted by expanding the line. */
export function useGameScore({position, pieces, rules, bans, banned, paused, delay, finish, showScore, enabled}: Options) {
  const available = hasIndependentScore('pikafish');
  const [score, setScore] = useState<(AnalysisScore & {position:LivePosition}) | null>(null);
  const [failed, setFailed] = useState<{position:LivePosition} | null>(null);
  const [expanded, setExpanded] = useState<{position:LivePosition} | null>(null);
  const [answer, setAnswer] = useState<{position:LivePosition; best?:AnalysisScore} | null>(null);
  const current = score?.position === position ? score : undefined;
  const replied = answer?.position === position;
  const content = useMemo(() => {
    if (!enabled) return null;
    return liveCommentary(position, finish, current, replied ? answer.best : undefined);
  }, [enabled, position, finish, current, replied, answer]);
  const needed = (enabled || showScore) && available && !finish && !content?.invalid;
  // A resumed search can retry after a disconnect. Opening the panel always starts spoiler-free.
  const request = useMemo(() => needed && !paused ? {position} : null, [position, needed, paused]);
  const panel = useMemo(() => enabled && !finish ? {position} : null, [position, enabled, finish]);
  const error = !!request && failed === request;
  const open = !!panel && expanded === panel;

  useEffect(() => {
    if (!request || current || error) return;
    const controller = new AbortController();
    const {signal} = controller;
    const timer = setTimeout(async () => {
      const {board, turn, history} = position;
      try {
        const best = await evaluate({board, banned, red:turn === 'red', history:history.map(step => step.hash),
          reversible:reversibleHistory(board, turn, history)}, signal);
        if (!signal.aborted) setScore({position, ...best});
      } catch {
        if (!signal.aborted) setFailed(request);
      }
    }, delay);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [position, banned, delay, request, current, error]);

  const child = useMemo(() => {
    if (!needed || paused || !open || !current || replied) return null;
    return ponderChildInput({pieces, turn:position.turn, history:position.history}, {
      from:{col:current.fx, row:current.fy}, to:{col:current.tx, row:current.ty},
    }, rules, bans);
  }, [position, pieces, rules, bans, paused, needed, current, open, replied]);
  useEffect(() => {
    // The first move may be terminal. Never search a finished child.
    if (!child) return;
    const controller = new AbortController();
    const {signal} = controller;
    void evaluate(child, signal).then(best => {
      if (!signal.aborted) setAnswer({position, best});
    }).catch(() => {
      if (!signal.aborted) setAnswer({position});
    });
    return () => controller.abort();
  }, [position, child]);

  return {score, commentary:content && {
    ...content, available, error, open, loading:needed && !paused && !error && !current,
    loadingReply:!!child,
    onToggle:() => setExpanded(open ? null : panel), retry:() => setFailed(null),
    retryReply:replied && !answer.best ? () => setAnswer(null) : undefined,
  }};
}
