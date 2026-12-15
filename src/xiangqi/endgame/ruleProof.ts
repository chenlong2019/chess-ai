import { drawReason, isAttackingPiece, reversibleHistory } from '../engine/draw.js';
import { moveKey, NON_CAPTURE_LIMIT, repetitionBans, stoppedPressure } from '../engine/repetition.js';
import { decodeSetup, encode, validateSetup } from '../setup';
import { advanceBoard, legalTargetsFor } from '../studyInput';
import type { GridPoint, Piece, PieceColor } from '../types';
import { opposite, type History, type Outcome } from './library';
import { hasSafety, matchesTableStep, tableIndex, type TableAdvice } from './tablebase';

type ReadSlot = (board:number[][],turn:PieceColor)=>number;
type Snapshot = ReturnType<typeof advanceBoard>['snapshot'];
type Limits = { nodes:number; deadline?:number; first?:string };
type Bounds = { low:number; high:number; witness?:string };
type Position = { pieces:Piece[]; board:number[][]; turn:PieceColor };
type Window = { start:number; distance:number };
const exact=(value:number):Bounds=>({low:value,high:value});
const key=(board:number[][],turn:PieceColor)=>turn+board.map(rank=>String.fromCharCode(...rank)).join('');
const distance=(v:number)=>v>61 && v<122?v-61:v>=1 && v<=61?v-1:Infinity;
const freshValue=(v:number)=>v>=170?v<210?1:-1:v>=122?0:v>61?1:-1;
const stopped=Symbol('proof stopped');

// Keep this synchronous pass short on phones. Cold blocks, long histories and
// difficult branches all share one budget. Normal search handles every miss.
export function quickTableMove(read:ReadSlot,board:number[][],turn:PieceColor,history:History,banned:readonly number[]) {
  return proveTableMove(read,board,turn,history,banned,{nodes:128,deadline:performance.now()+4});
}

/** Independent interval minimax over the game's actual moves. Each leaf only
 * contributes the bounds valid with its own rule history. Unknown children
 * remain [-1,1], so an unfinished branch can never certify a draw. */
export function proveTableMove(read:ReadSlot,board:number[][],turn:PieceColor,history:History,
  banned:readonly number[],limits:Limits):TableAdvice | undefined {
  if (banned.length || NON_CAPTURE_LIMIT!==60 || !board.some(row=>row.some(isAttackingPiece))) return;
  const line:Snapshot[]=[];
  const previous=new Map<string,number>();
  let nodes=0;
  function checkTime() {
    if (limits.deadline!==undefined && performance.now()>=limits.deadline) throw stopped;
  }
  function extend(window:Window,diagram:string,slot:number) {
    const repeat=previous.get(diagram);
    // A missing repeated slot has no known rank. It must block every shortcut
    // that relies on a strictly decreasing distance, even when a child exists.
    return repeat===undefined ? window : {start:Math.max(repeat,window.start),distance:Math.min(slot?distance(slot):0,window.distance)};
  }
  function search(pos:Position,slot:number,window:Window,depth:number,alpha:number,beta:number,root=false):Bounds {
    if (++nodes>limits.nodes) throw stopped;
    checkTime();
    if (slot===1) return exact(-1); // No legal move, including stalemate.
    const {pieces,board,turn}=pos;
    const restrictions=window.start>=0 && line.length>=7 ? repetitionBans(line,pieces,board,turn) : new Map<number,string>();
    const terminal=line.length>=NON_CAPTURE_LIMIT || (window.start>=0 && !!drawReason(board,turn,line));
    if (root && (terminal || restrictions.size)) throw stopped;
    let low=-1, high=1;
    if (!root && !terminal && !restrictions.size) {
      const d=distance(slot);
      if (slot>0 && slot<122 && d<=window.distance) {
        const result=freshValue(slot);
        if (line.length+d<=NON_CAPTURE_LIMIT) return exact(result);
        if (result>0) low=0; else high=0;
      }
    }
    if (!terminal && !restrictions.size && slot>=122) {
      const cycle=window.start<0?null:line.slice(window.start);
      if (hasSafety(slot,true) && (!cycle || stoppedPressure(cycle,turn))) low=0;
      if (hasSafety(slot,false) && (!cycle || stoppedPressure(cycle,opposite(turn)))) high=0;
    }
    if (!root && !terminal && !restrictions.size && (!depth || low===high || low>=beta || high<=alpha)) return {low,high};
    const rules=board.slice().reverse();
    const moves:{from:GridPoint;to:GridPoint;code:string;rank:number}[]=[];
    for (const piece of pieces) if (piece.color===turn) {
      const from=piece.at;
      for (const to of legalTargetsFor(rules,from,restrictions)) {
        const code=`${from.col}${from.row}${to.col}${to.row}`;
        moves.push({from,to,code,rank:root && code===limits.first?2:board[to.row][to.col]?1:0});
      }
    }
    if (!moves.length) return exact(-1);
    if (terminal) return exact(0);
    if (!depth) return {low,high};
    moves.sort((a,b)=>b.rank-a.rank);
    let achieved=-2, possible=-2, witness:string | undefined;
    const here=key(board,turn), prior=previous.get(here);
    previous.set(here,line.length);
    for (const {from,to,code} of moves) {
      const {pieces:nextPieces,snapshot}=advanceBoard(pos,from,to);
      const next:Position={board:snapshot.after,pieces:nextPieces,turn:opposite(turn)};
      const value=read(next.board,next.turn);
      let child:Bounds;
      if (board[to.row][to.col]) {
        if (++nodes>limits.nodes) throw stopped;
        checkTime();
        child=value>0 && value<250 ? exact(freshValue(value)) : {low:-1,high:1};
      } else {
        line.push(snapshot);
        const context=extend(window,key(next.board,next.turn),value);
        child=search(next,value,context,depth-1,-Math.min(high,beta),-Math.max(alpha,achieved));
        line.pop();
      }
      if (-child.high>achieved) {achieved=-child.high;witness=code;}
      possible=Math.max(possible,-child.low);
      if (achieved>=high || achieved>=beta) {possible=high;break;}
    }
    if (prior===undefined) previous.delete(here); else previous.set(here,prior);
    // At the root an abstract lower bound alone is insufficient: the returned
    // move itself must attain the proven value against every legal response.
    return {low:root ? achieved : Math.max(low,achieved), high:Math.min(high,possible),witness};
  }
  try {
    const slot=read(board,turn);
    if (slot===1 || (!slot && !tableIndex(board,turn))) return;
    const {origin,first,moves}=reversibleHistory(board,turn,history);
    if (moves.length>=NON_CAPTURE_LIMIT || (!moves.length && slot>0 && slot<250)) return;
    const start=history.length-moves.length;
    for (let i=history.length-1;i>=Math.max(0,start-1);i--) {
      const step=history[i];
      if (!matchesTableStep(step,history[i+1]?.before??board,history[i+1]?.turn??turn)) return;
      if (i<start && !step.before[step.move.to.row][step.move.to.col]) return;
    }
    let startingPieces:Piece[];
    try {
      startingPieces=decodeSetup(origin);
      if (!slot) {
        // A five-piece class need not be installed to prove a winning capture
        // into the complete four-piece base or play out the last clock plies.
        // No bound comes from the missing slot. Validate the diagram separately.
        if (startingPieces.length!==5) return;
        validateSetup(startingPieces,first);
      }
    } catch {return;}
    let position:Position={board:encode(startingPieces),pieces:startingPieces,turn:first};
    let window:Window={start:-1,distance:Infinity};
    for (const code of moves) {
      checkTime();
      const [x,y,u,v]=Array.from(code as string,Number);
      if (window.start>=0 && (drawReason(position.board,position.turn,line) ||
          repetitionBans(line,position.pieces,position.board,position.turn).has(moveKey(x,y,u,v)))) return;
      const {pieces,snapshot}=advanceBoard(position,{col:x,row:y},{col:u,row:v});
      previous.set(key(position.board,position.turn),line.length);
      line.push(snapshot);
      position={pieces,board:snapshot.after,turn:opposite(position.turn)};
      const id=key(position.board,position.turn);
      if (previous.has(id)) window=extend(window,id,read(position.board,position.turn));
    }
    if (key(board,turn)!==key(position.board,position.turn)) return;
    const remaining=NON_CAPTURE_LIMIT-moves.length;
    // Far from the clock, don't expand a missing class into a general search.
    const maxDepth=!slot && remaining>3 ? 1 : remaining;
    for (let depth=1;depth<=maxDepth;depth++) {
      const result=search(position,slot,window,depth,-2,2,true);
      if (result.witness && result.low===result.high) {
        const [x,y,u,v]=Array.from(result.witness,Number);
        return {key:moveKey(x,y,u,v),code:result.witness,outcome:(result.low||0) as Outcome,distance:null,proofNodes:nodes};
      }
    }
  } catch (error) {
    if (error!==stopped) throw error;
  }
}
