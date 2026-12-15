import assert from 'node:assert/strict';
import test from 'node:test';
import { formatHint, rankCandidates } from '../src/xiangqi/candidateMoves.ts';
import { INITIAL_RED_BOTTOM_BOARD, MATE_SCORE, rankMoves } from '../src/xiangqi/engine/chess-ai.js';
import { moveKey } from '../src/xiangqi/engine/repetition.js';
import { deepenHint } from '../src/xiangqi/hintSearch.ts';

function rook(name, row, score, depth = 5) {
  return { name, from:{col:7,row:7}, to:{col:7,row}, score, depth };
}
const quick = Object.freeze([
  rook('車2进4',3,-88), rook('車2进2',5,-93), rook('車2退1',8,-109), rook('車2进5',2,-110),
].map(Object.freeze));
const reviewed = [rook('車2进4',3,-219,13), rook('車2进2',5,-227,12)];

test('a falling ponder score can leave the top two and the new leader supplies the hint', () => {
  const first = rankCandidates(quick, [reviewed[0]]);
  assert.deepEqual(first.map(m => m.score), [-93,-109,-110,-219]);
  const result = rankCandidates(quick, reviewed);
  assert.deepEqual(result.map(m => [m.name,m.score,m.depth]), [
    ['車2退1',-109,5], ['車2进5',-110,5], ['車2进4',-219,13], ['車2进2',-227,12],
  ]);
  assert.equal(formatHint(result[0]), '車2退1');
  assert.deepEqual(rankCandidates(quick, reviewed.slice().reverse()), result);
  assert.deepEqual(quick.map(m => m.score), [-88,-93,-109,-110]);
});

test('the Black player maximizes their own score, so displayed Red scores ascend', () => {
  const result = rankCandidates(quick, [{...reviewed[0],score:103}, {...reviewed[1],score:211}]);
  assert.deepEqual(result.map(m => -m.score), [-211,-103,109,110]);
  assert.equal(formatHint(result[0]), '車2进2');
});

test('a hint updates one coordinate pair, without pinning it or claiming its depth for another move', () => {
  const hint = {move:rook('車2进4',3,-234,14),target:64};
  const result = rankCandidates(quick, reviewed, hint);
  assert.deepEqual(result.map(m => m.score), [-109,-110,-227,-234]);
  assert.match(formatHint(result[0], hint), /^車2退1 · 5 层/);
  assert.equal(result.at(-1), hint.move);
  const better = {move:rook('車2进4',3,75,15),target:64};
  assert.equal(rankCandidates(quick, reviewed, better)[0], better.move);
  assert.deepEqual(rankCandidates([], reviewed, better), [better.move]);
  assert.deepEqual(rankCandidates([], reviewed), []);
  assert.deepEqual(rankCandidates(quick, reviewed, {move:quick[0]}), rankCandidates(quick,reviewed));
});

test('ties prefer a solved result then deeper searches, and matching names do not coalesce', () => {
  const secondRook = {...quick[0], from:{col:7,row:6},to:{col:7,row:2},depth:8};
  const solved = {...quick[2],score:quick[0].score,solved:true,depth:0};
  const sameDepth = {...quick[1],score:quick[0].score};
  assert.deepEqual(rankCandidates([quick[0],sameDepth,secondRook,solved],[]),[solved,secondRook,quick[0],sameDepth]);
  const mate = {...quick[0],score:MATE_SCORE-3};
  assert.equal(rankCandidates(quick,[mate])[0],mate);
  assert.equal(rankCandidates(quick,[{...mate,score:-mate.score}]).at(-1).score,-mate.score);
});

test('forced JS hints stay local and forced C++ hints report unavailability without publishing a JS move', async t => {
  const board = Array.from({length:10},()=>Array(9).fill(0));
  board[9][3]=5; board[0][4]=12; board[1][0]=1; board[2][1]=1;
  const cpp = t.mock.fn(async()=>null);
  const updates = [];
  const {signal} = new AbortController();
  await deepenHint({red:true,board},signal,move=>updates.push(move),cpp,'js');
  assert.equal(cpp.mock.callCount(),0);
  assert.equal(updates.length,1);
  assert.equal(updates[0].proven,true);
  await assert.rejects(deepenHint({red:true,board},signal,move=>updates.push(move),cpp,'cpp'),/C\+\+ 深度提示/);
  assert.equal(cpp.mock.callCount(),1);
  assert.equal(updates.length,1);
});

test('a proved root draw rules out optimistic estimates but retains all legal moves', async () => {
  const updates=[];
  await deepenHint({red:true,board:INITIAL_RED_BOTTOM_BOARD},new AbortController().signal,
    move=>updates.push(move),async()=>({best:{fx:7,fy:7,tx:7,ty:3,depth:0,score:0},
      timing:{path:'cpp',graph:{positions:17,cached:true,distance:null}}}));
  assert.equal(updates.length,1);
  const {score,depth,solved,proven}=updates[0];
  assert.ok(solved && proven);
  const hint = {move:{...quick[0],score,depth,solved},proven};
  const result = rankCandidates(quick,[{...quick[1],score:105}],hint);
  assert.deepEqual(result.map(m => m.score), [0,-109,-110,null]);
  assert.equal(result[0],hint.move);
  assert.equal(formatHint(result[0],hint),'車2进4 · 已确定结果');
});

test('quick search returns all and only allowed moves in descending turn score for either side', () => {
  for (const red of [true,false]) {
    const banned = red ? moveKey(4,6,4,5) : moveKey(4,3,4,4);
    for (const budget of [0, 200, 800]) {
      const moves = rankMoves(INITIAL_RED_BOTTOM_BOARD,red,budget,[banned]);
      const keys = new Set(moves.map(({from,to})=>moveKey(from.col,from.row,to.col,to.row)));
      assert.equal(moves.length,43);
      assert.equal(keys.size,43);
      assert.ok(!keys.has(banned));
      assert.ok(moves.every((move,i)=>!i || moves[i-1].score>=move.score));
      assert.equal(moves[0].score,Math.max(...moves.map(m=>m.score)));
    }
  }
});
