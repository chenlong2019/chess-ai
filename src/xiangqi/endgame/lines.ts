import { drawReason } from '../engine/draw.js';
import { moveKey, repetitionBans } from '../engine/repetition.js';
import { recordLine, type GameRecord, type RecordMove } from '../recordFormat';
import { variationForks } from '../recordNavigation';
import { decodeSetup, encode } from '../setup';
import { advanceBoard } from '../studyInput';
import { afterMove, moveCode, opposite, studyRecord, type Notes, type Problem, type Study } from './library';

export function movePoints(code: string) {
  return {from:{col:+code[0],row:+code[1]}, to:{col:+code[2],row:+code[3]}};
}

/** A derived test position starts at its own diagram. Preserve the original
 * annotations and branch choices without importing earlier rule history. */
export function readStudy(problem: Problem, origin: Study, notes: Notes | undefined, lineIndex: number) {
  const source = problem.proof?.source;
  const offset = source?.ply ?? 0;
  const record = studyRecord(origin,notes);
  const line = recordLine(record, lineIndex);
  const setups = [origin.setup];
  let pieces = decodeSetup(origin.setup);
  const history = line.moves.map(move => {
    const code = moveCode(move);
    const {from,to} = movePoints(code);
    const step = advanceBoard({pieces,turn:move[0]},from,to);
    pieces = step.pieces;
    setups.push(afterMove(setups[setups.length-1],code));
    return step.snapshot;
  });
  if (setups[offset] !== problem.study.setup) throw Error('原谱分支与所选残局不符');
  const forks = variationForks(record,lineIndex,history);
  const moves = line.moves.slice(offset);
  // Historical lines can continue past this app's draw or repetition limit.
  // They remain readable in full, but a drill must stop before playing through it.
  const rules = history.slice(offset).map(({turn,before,pieces,move:{from,to}},i)=>{
    const prefix = history.slice(offset,offset+i);
    const bans:Map<number,string> = repetitionBans(prefix,pieces,before,turn);
    return {bans, draw:!!drawReason(before,turn,prefix), forbidden:bans.has(moveKey(from.col,from.row,to.col,to.row))};
  });
  const stop = rules.findIndex(r=>r.draw || r.forbidden);
  const drillEnd = stop < 0 ? moves.length : stop;
  function choices(ply: number) {
    const fork = forks.find(f => f.ply === offset + ply + 1);
    if (!fork) return [];
    return fork.choices.flatMap(({lineIndex,name,move},i) => move ? [{...move,lineIndex,name,number:i+1}] : []);
  }
  function follow(ply: number, code: string) {
    if (moves[ply] && moveCode(moves[ply]) === code) return lineIndex;
    return choices(ply).find(({from,to}) => `${from.col}${from.row}${to.col}${to.row}` === code)?.lineIndex;
  }
  // A recorded variation can end just before a forbidden continuation. The
  // last diagram still needs a ban list when showing live table advice.
  const finalTurn=moves.length%2 ? opposite(problem.study.turn) : problem.study.turn;
  const finalBans:Map<number,string>=repetitionBans(history.slice(offset),pieces,encode(pieces),finalTurn);
  return {moves, choices, follow, drillEnd, bans:(ply:number)=>ply===moves.length?finalBans:rules[ply]?.bans,
    history:(ply:number)=>history.slice(offset,offset+ply),
    setup:(ply: number)=>setups[offset+ply], note:(ply:number)=>line.annotations?.[offset+ply]};
}

export function matchPrefix(problem: Problem, moves: RecordMove[]): GameRecord {
  const {setup,turn} = problem.study;
  return {format:'xiangqi-record',version:1,setup,initialTurn:turn,turn:moves.length%2 ? opposite(turn) : turn,
    cursor:moves.length,moves};
}
