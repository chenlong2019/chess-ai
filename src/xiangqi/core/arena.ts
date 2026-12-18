import { engineLabels, type EngineChoice } from '../gameEngine';
import { exportPgn, type GameResult } from '../recordFormat';
import { validTrendTimeMs, type ReviewAnalysisResult } from './review';
import { advancePosition, restoreGameRecord, serializeRecord } from './position';

export type Seat = 'A' | 'B';
export type Role = Seat | 'judge';
export type Engine = Exclude<EngineChoice,'auto'>;
export type SearchSettings = {engine:Engine; threads:number; timeMs:number};
export type ArenaConfig = Record<Role,SearchSettings> & {games:number; maxPlies:number; alternate:boolean};
export const arenaRoles: Role[] = ['A','B','judge'];
export const roleNames = {A:'选手 A', B:'选手 B', judge:'评估引擎'};
export const defaultArena: ArenaConfig = {
  A:{engine:'cpp',threads:2,timeMs:1000}, B:{engine:'pikafish',threads:2,timeMs:1000},
  judge:{engine:'pikafish',threads:2,timeMs:300}, games:2, maxPlies:300, alternate:true,
};
export type ArenaGame = {
  number:number; red:Seat; black:Seat;
  review:ReturnType<typeof restoreGameRecord>['restored'];
  searches:ReviewAnalysisResult[];
  points:ReviewAnalysisResult[];
  reason?:string;
};
export type ArenaBatch = {config:ArenaConfig; games:ArenaGame[]};

export function configError(config:ArenaConfig) {
  for (const role of arenaRoles) {
    const {engine,threads,timeMs} = config[role];
    if (!['cpp','pikafish','js'].includes(engine)) return `${roleNames[role]}请选择引擎`;
    if (!Number.isInteger(threads) || threads < 1 || threads > (engine==='js' ? 1 : 32)) {
      return `${roleNames[role]}${engine==='js' ? '的 JS 引擎仅支持单线程' : '的线程数应为 1–32 的整数'}`;
    }
    if (!validTrendTimeMs(timeMs)) return `${roleNames[role]}的计算时间应为 50–60000 毫秒的整数`;
  }
  if (!Number.isInteger(config.games) || config.games < 1 || config.games > 100) return '对局数量应为 1–100 的整数';
  if (!Number.isInteger(config.maxPlies) || config.maxPlies < 1 || config.maxPlies > 1000) return '每局手数上限应为 1–1000 的整数';
}

export function seats(config:ArenaConfig, number:number):{red:Seat;black:Seat} {
  const swap = config.alternate && number%2===0;
  return swap ? {red:'B',black:'A'} : {red:'A',black:'B'};
}

// Include scheduled games without creating a board history until the runner starts them.
export function arenaSlots<T extends Pick<ArenaGame,'number'|'red'|'black'|'reason'> = ArenaGame>(config:ArenaConfig, games:readonly T[] = []) {
  const size = Number.isInteger(config.games) && config.games>0 && config.games<=100 ? config.games : 0;
  return Array.from({length:size},(_,index)=>{
    const number = index+1, game = games.at(index);
    const {red,black} = game ?? seats(config,number);
    const group = !game ? 'waiting' : game.reason ? 'finished' : 'current';
    return {number,red,black,game,group} as const;
  });
}

export function newGame(config:ArenaConfig, number:number): ArenaGame {
  const {red,black} = seats(config,number);
  const player = (seat:Seat) => `${seat} · ${engineLabels[config[seat].engine]}`;
  const {restored:review} = restoreGameRecord({format:'xiangqi-record',version:1,initialTurn:'red',turn:'red',
    selfplayOpening:null,cursor:0,moves:[],result:'*',pgnHeaders:{Event:'AI 对弈测试',Round:String(number),Red:player(red),Black:player(black)}});
  return {number,red,black,review,searches:[],points:[]};
}

export function startArena(config:ArenaConfig): ArenaBatch {
  const error = configError(config);
  if (error) throw Error(error);
  return {config,games:[newGame(config,1)]};
}

// Exactly one outstanding search. A committed move always has its own search
// and a pre-move evaluation. Resuming starts at the first missing result.
export function nextRole(game:ArenaGame):Role {
  return game.points.length === game.review.history.length ? 'judge' : game[game.review.turn];
}

export function applyPoint(game:ArenaGame,config:ArenaConfig,point:ReviewAnalysisResult):ArenaGame {
  const {review,points,searches}=game;
  const ply=review.history.length;
  const role=nextRole(game);
  if (game.reason || point.ply!==ply) throw Error('对局步骤不连续');
  let updated:ArenaGame;
  if (role==='judge') {
    updated = {...game,points:[...points,point]};
    // Check the actual terminal position before applying the test's ply limit.
    if (point.terminal || ply>=config.maxPlies) {
      const score = point.terminal ? point.redScore : 0;
      const result:GameResult = !score ? '1/2-1/2' : score>0 ? '1-0' : '0-1';
      const reason = point.terminal ?? `和棋 · 达到 ${config.maxPlies} 手上限`;
      updated.reason = reason;
      updated.review = {...review,recordResult:result,annotations:{[ply]:reason}};
    }
  } else {
    if (!point.move) throw Error('没有可执行的着法');
    const {pieces,snapshot} = advancePosition(review,point.move.from,point.move.to,true);
    updated = {...game,searches:[...searches,point],review:{...review,pieces,
      history:[...review.history,snapshot],turn:review.turn==='red' ? 'black' : 'red'}};
  }
  return updated;
}

export function standings(games:readonly ArenaGame[]) {
  const stats = {A:0,B:0,draws:0,completed:0};
  for (const game of games) {
    if (!game.reason) continue;
    stats.completed++;
    if (game.review.recordResult==='1/2-1/2') stats.draws++;
    else stats[game.review.recordResult==='1-0' ? game.red : game.black]++;
  }
  return stats;
}

export function arenaRecord(game:ArenaGame, format:'json'|'pgn') {
  const json = serializeRecord(game.review,null);
  return format==='json' ? json : exportPgn(json);
}
