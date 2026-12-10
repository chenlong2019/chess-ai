import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { positionHash } from '../src/xiangqi/engine/chess-ai.js';

// Only mount-free record helpers are exercised, so native device services
// need not be loaded in the Node test process.
const nativeImports = {
  'react-native': 'export const AppState={}, Platform={}',
  '@react-native-async-storage/async-storage': 'export default {}',
  './analysisClient': 'export const iosCloudBook=null,requestAnalysis=null,requestCpp=null,searchHintToDepth=null,usesCpp=false',
  './useGameAudio': 'export const useGameAudio=null',
};
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/useGame.ts') && Object.hasOwn(nativeImports,specifier)) {
    return next('data:text/javascript,' + encodeURIComponent(nativeImports[specifier]),context);
  }
  if (specifier.startsWith('.') && context.parentURL) {
    for (const ext of ['.ts', '.js']) if (existsSync(new URL(specifier + ext, context.parentURL))) {
      return next(specifier + ext, context);
    }
  }
  return next(specifier, context);
} });
const { studyBoardInput } = await import('../src/xiangqi/studyInput.ts');
const { encode } = await import('../src/xiangqi/setup.ts');
const { restoreGameRecord, advanceStudyReview, reviewCheckNotice } = await import('../src/xiangqi/useGame.ts');
const { recordLine } = await import('../src/xiangqi/recordFormat.ts');
hooks.deregister();

const point = (col, row) => ({col, row});
const piece = (kind, color, col, row) => ({kind,color,id:kind+col+row,at:point(col,row)});
const kings = [piece('king','red',4,9),piece('king','black',3,0)];

test('review uses the displayed ply for check, checkmate and stalemate notices', () => {
  const kings=[piece('king','red',3,9),piece('king','black',4,0)];
  const checked=[...kings,piece('rook','red',4,7)];
  const stalemate=[...kings,piece('rook','red',5,1)];
  const mate=[...stalemate,piece('rook','red',4,1)];
  for(const [pieces,notice] of [[checked,'将军'],[stalemate,'困毙'],[mate,'绝杀'],[kings,null]]) {
    assert.equal(reviewCheckNotice({pieces,turn:'black',history:[]},0),notice);
    const step={pieces,turn:'black',before:encode(pieces)};
    assert.equal(reviewCheckNotice({pieces:kings,turn:'red',history:[step]},0),notice);
  }
});

test('select, switch, cancel and capture in a study, without changing the record', () => {
  const rook = piece('rook','red',1,5);
  const pawn = piece('pawn','red',0,6);
  const enemy = piece('horse','black',1,3);
  const record = {pieces:[...kings,rook,pawn,enemy],turn:'red',history:[]};
  const original = structuredClone(record);
  const click = (selected, at) => studyBoardInput(record, 0, selected).press(at);
  assert.deepEqual(click(null, rook.at).selected, rook.at);
  assert.deepEqual(click(rook.at, pawn.at).selected, pawn.at);
  assert.equal(click(pawn.at,pawn.at).selected, null);
  assert.equal(click(null,enemy.at).selected, null);
  const input = studyBoardInput(record,0,rook.at);
  assert.ok(input.legalTargets.some(at => at.col === 1 && at.row === 3));
  assert.deepEqual(input.press(enemy.at).move, ['red',1,5,1,3]);
  assert.equal(input.press(point(2,4)).error, '不符合走棋规则');
  assert.deepEqual(record,original);
});

test('check must be answered and an intervening piece cannot expose facing generals', () => {
  const rook = piece('rook','red',1,7);
  const checked = {pieces:[...kings,rook,piece('rook','black',4,4)],turn:'red',history:[]};
  const input = studyBoardInput(checked,0,rook.at);
  assert.equal(input.press(point(1,6)).error, '请先应将');
  assert.deepEqual(input.press(point(4,7)).move, ['red',1,7,4,7]);
  const pinned = piece('rook','black',4,6);
  const facing = {pieces:[piece('king','red',4,9),piece('king','black',4,0),pinned],turn:'black',history:[]};
  assert.equal(studyBoardInput(facing,0,pinned.at).press(point(3,6)).move, undefined);
});

test('reviewing a long-check sequence uses only history up to the displayed position', () => {
  let pieces = [piece('king','red',5,9),piece('king','black',3,0),piece('rook','red',4,3)];
  let turn = 'red';
  const history = [];
  const cycle = [[4,3,3,3],[3,0,4,0],[3,3,4,3],[4,0,3,0]];
  for (const [fx,fy,tx,ty] of [...cycle,...cycle]) {
    const before = encode(pieces);
    const moved = pieces.map(p => p.at.col === fx && p.at.row === fy ? {...p,at:point(tx,ty)} : p);
    history.push({pieces, turn, before, after:encode(moved), hash:positionHash(before,turn==='red'),
      move:{from:point(fx,fy),to:point(tx,ty)}});
    pieces = moved;
    turn = turn==='red'?'black':'red';
  }
  const record = {pieces,turn,history};
  const original = structuredClone(record);
  for (const cursor of [0,4]) {
    assert.deepEqual(studyBoardInput(record,cursor,point(4,3)).press(point(3,3)).move, ['red',4,3,3,3]);
  }
  assert.equal(studyBoardInput(record,8,point(4,3)).press(point(3,3)).error,'长将须变着');
  assert.deepEqual(record,original);
});

test('incremental review of a fork and its continuation matches replaying the whole line', () => {
  const record = {
    format:'xiangqi-record',version:1,initialTurn:'red',turn:'black',cursor:0,result:'1-0',
    pgnHeaders:{Red:'红方棋手'},annotations:{1:'共有局面',2:'主线专属'},
    moves:[['red',7,7,4,7],['black',7,0,6,2],['red',7,9,6,7]],
    variations:[{parent:-1,start:1,study:true,moves:[['black',1,0,2,2],['red',4,7,4,3]],annotations:{1:'推演注解'}}],
  };
  const settings = {red:'human',black:'human',soundEffects:false};
  const review = restoreGameRecord(record,settings,'replay').restored;
  const original = structuredClone(review);
  const line = recordLine(record,0);
  const firstStep = {...line,moves:line.moves.slice(0,2),turn:'red'};
  const branch = advanceStudyReview(review,1,firstStep);
  assert.strictEqual(branch.history[0],review.history[0]);
  assert.notStrictEqual(branch.history[1],review.history[1]);
  assert.deepEqual(branch.annotations,{1:'共有局面',2:'推演注解'});
  const extended = advanceStudyReview(branch,2,line);
  assert.strictEqual(extended.history[1],branch.history[1]);
  const full = restoreGameRecord(line,settings,'replay').restored;
  for (const key of ['history','pieces','turn','annotations','recordResult','pgnHeaders']) {
    assert.deepEqual(extended[key],full[key],key);
  }
  assert.deepEqual(review,original);
  assert.throws(() => advanceStudyReview(review,1,line),/手数/);
});
