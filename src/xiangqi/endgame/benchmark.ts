import type { Input, Jobs } from '../analysisJobs';
import { searchGameMove } from '../gameEngine';
import { legalSearchMove } from '../ponder';
import type { PieceColor } from '../types';
import { readBoard } from './library';

type Search = (input: Input, signal: AbortSignal) => Promise<Jobs['move']>;

/** The search boundary deliberately accepts no study, reference move or proof. */
export async function blindMove(engine: 'cpp' | 'js', setup: string, turn: PieceColor, timeMs: number,
  signal: AbortSignal, cpp: Search | null, js: Search) {
  const input: Input = {board:readBoard(setup),red:turn==='red',timeMs,cppThreads:1,
    gameplaySearch:true,book:false,blindTest:true};
  const {best,timing} = await searchGameMove(engine,input,signal,cpp,js);
  if (signal.aborted) throw Error('已停止测试');
  const expectedPath = engine==='cpp' ? timing.path==='cpp' && timing.workers===1 :
    ['worker','js','sync'].includes(timing.path) && (timing.workers ?? 1)===1;
  if (!expectedPath || !best || best.book || timing.book || timing.graph || timing.tablebase || timing.teacherHint !== undefined || timing.endgameHint !== undefined ||
      !legalSearchMove(input,best) || !Number.isFinite(best.score) || !Number.isFinite(timing.searchMs) || timing.searchMs! < 0)
    throw Error('没有获得合法的无库搜索结果');
  return {code:`${best.fx}${best.fy}${best.tx}${best.ty}`,elapsedMs:timing.searchMs!,depth:best.depth,
    nodes:timing.nodes ?? best.finalindex};
}
