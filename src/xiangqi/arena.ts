import { analyzeReviewPosition } from './reviewAnalysis';
import { applyPoint, newGame, nextRole, type ArenaBatch } from './core/arena';
export * from './core/arena';

export async function stepArena(batch:ArenaBatch, signal:AbortSignal):Promise<ArenaBatch> {
  const {config,games} = batch;
  const game = games[games.length-1];
  if (game.reason) return batch;
  const {review} = game;
  const ply = review.history.length;
  const role = nextRole(game);
  const {engine,timeMs,threads} = config[role];
  const point = await analyzeReviewPosition(review,ply,timeMs,signal,engine,{role,gameId:review.id,threads});
  if (signal.aborted) throw Object.assign(Error('测试已停止'),{name:'AbortError'});
  const updated = applyPoint(game,config,point);
  const next = [...games.slice(0,-1),updated];
  if (updated.reason && games.length<config.games) next.push(newGame(config,games.length+1));
  return {config,games:next};
}

