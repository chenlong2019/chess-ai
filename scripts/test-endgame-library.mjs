import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { afterMove, compactStudy, createLibrary, indexStudies, moveCode, opposite, lookupEndgame, orient,
  positionKey, problemKey, readBoard, studyRecord } from '../src/xiangqi/endgame/library.ts';
import pack from '../src/xiangqi/endgame/positions.json' with {type:'json'};
import scores from '../src/xiangqi/endgame/teacher-scores.json' with {type:'json'};
import { estimateText } from '../src/xiangqi/endgame/teacher.ts';
import { compareTests, filterProblems, grade, poolFor, recordAttempt, selectQuestions, summarize } from '../src/xiangqi/endgame/training.ts';
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js';
import { chineseChessAI, inspectHintPosition } from '../src/xiangqi/engine/chess-ai.js';
import { moveKey } from '../src/xiangqi/engine/repetition.js';

const mockStore = `export const data = new Map();
  export default {getItem:async k=>data.get(k),setItem:async(k,v)=>{await Promise.resolve();data.set(k,v)}};`;
const mock = code=>'data:text/javascript,' + encodeURIComponent(code);
const hooks = registerHooks({resolve(s, ctx, next) {
  if (ctx.parentURL?.endsWith('/endgame/storage.ts')) {
    if (s==='@react-native-async-storage/async-storage') return next(mock(mockStore),ctx);
    if (s==='react') return next(mock('export const useEffect=()=>{}, useSyncExternalStore=(_,read)=>read()'),ctx);
    if (s==='./builtin') return next(mock(`export function prepareLibrary(){} export const pack={sha256:'${pack.sha256}'}`),ctx);
  }
  if (s.startsWith('.') && ctx.parentURL) for (const ext of ['.ts','.js']) {
    if (existsSync(new URL(s+ext,ctx.parentURL))) return next(s+ext,ctx);
  }
  return next(s,ctx);
}});
const {recordLine,parseRecordText} = await import('../src/xiangqi/recordFormat.ts');
const {decodeSetup,validateSetup} = await import('../src/xiangqi/setup.ts');
const {advanceBoard} = await import('../src/xiangqi/studyInput.ts');
const {readStudy,matchPrefix,movePoints} = await import('../src/xiangqi/endgame/lines.ts');
const {extractNotes} = await import('../src/xiangqi/endgame/notes.ts');
const {blindMove} = await import('../src/xiangqi/endgame/benchmark.ts');
const {loadNotebook,readNotebook,savePractice,saveTest,saveNotes,toggleFlag,useNotebook} = await import('../src/xiangqi/endgame/storage.ts');
const {data} = await import(mock(mockStore));
hooks.deregister();

const library = createLibrary(pack);
const at = n=>library.byKey.get(String(n));
const codeOf = m=>`${m.fx}${m.fy}${m.tx}${m.ty}`;
const asKey = code=>moveKey(...Array.from(code,Number));
const legal = p=>inspectHintPosition(readBoard(p.study.setup),p.study.turn==='red').moves.map(codeOf);

test('the built-in library contains only diagrams and move facts, keyed by board and side',()=>{
  assert.equal(pack.name,'象棋实用残局');
  assert.equal(pack.studies.length,570);
  assert.equal(library.problems.length,569);
  assert.equal(at(254),at(255));
  assert.notEqual(positionKey(at(1).study.setup,'black'),at(1).id);
  assert.equal(library.byId.size,library.problems.length + Object.values(pack.proofs).filter(p=>p.source).length);
  assert.throws(()=>createLibrary({...pack,version:2}),/版本/);
  for (const row of pack.studies) {
    assert.ok(Object.keys(row).every(k=>['setup','main','branches','number','turn','result'].includes(k)));
    assert.deepEqual(compactStudy(parseRecordText(JSON.stringify(studyRecord(row))),row.number),row);
    validateSetup(decodeSetup(row.setup),row.turn);
  }
  for (const p of library.byId.values()) {
    assert.equal(at(problemKey(p)),p);
    assert.ok(p.title && !p.title.includes('undefined'));
  }
});

test('every recorded main line and nested variation starts at its parent and contains legal moves',()=>{
  let branches=0, plies=0;
  const observed = new Map();
  for (const row of pack.studies) {
    const record = studyRecord(row);
    const base = at(row.number);
    for (let idx=-1; idx<(row.branches?.length ?? 0); idx++) {
      const study = readStudy(base,row,undefined,idx);
      const {moves} = recordLine(record,idx);
      const start = record.variations?.[idx]?.start ?? 0;
      if (idx>=0) {
        branches++;
        const parent = readStudy(base,row,undefined,record.variations[idx].parent);
        assert.equal(parent.setup(start),study.setup(start));
        assert.equal(parent.follow(start,moveCode(moves[start])),idx);
      }
      for (let i=start; i<moves.length; i++) {
        const [side,fx,fy,tx,ty] = moves[i];
        const name = `${row.number}/${idx}/${i}`;
        const setup = study.setup(i);
        const code = moveCode(moves[i]);
        const board = readBoard(setup);
        assert.equal(side,i%2 ? opposite(row.turn) : row.turn,name);
        assert.ok(board[fy][fx] && (board[fy][fx]<8)===(side==='red'),name);
        assert.ok(canMove(board.reverse(),9-fy,fx,9-ty,tx),name);
        assert.equal(study.setup(i+1),afterMove(setup,code),name);
        assert.equal(study.follow(i,code),idx,name);
        const key = positionKey(setup,side);
        const seen = observed.get(key) ?? new Set();
        seen.add(code); observed.set(key,seen);
        plies++;
      }
    }
  }
  assert.deepEqual({branches,plies},{branches:1210,plies:19673});
  const result = indexStudies(pack.studies);
  assert.deepEqual([result.total,result.positions.size,result.plies,result.pairs],[19795,18108,19673,19384]);
  assert.equal(result.positions.size,observed.size);
  for (const [id,{main,variations}] of result.positions) {
    assert.deepEqual(new Set([...main,...variations]),observed.get(id));
    assert.equal(library.uniqueMain(id),main.length>1 ? '' : main[0]);
  }
});

test('each verified question covers every legal first move and has a meaningful alternative',()=>{
  assert.ok(library.verified.length>=718);
  assert.ok(library.verified.filter(p=>p.study.turn==='black').length>=86);
  assert.ok(library.verified.filter(p=>p.proof.outcome===0).length>=128);
  assert.ok(library.verified.filter(p=>p.pieces===5).length>=549);
  assert.ok(library.verified.some(p=>p.proof.source?.line>=0));
  assert.ok(!library.verified.includes(at(1)), 'all legal choices retain the draw');
  for (const [id,proof] of Object.entries(pack.proofs)) {
    const item = library.byId.get(id);
    assert.ok(item);
    const moves = legal(item);
    assert.ok(Object.keys(proof.moves).every(code=>moves.includes(code)));
    assert.equal(proof.outcome,proof.moves[proof.best]);
    assert.equal(proof.outcome,Math.max(...Object.values(proof.moves)));
    assert.equal(proof.complete,Object.keys(proof.moves).length===moves.length);
    const line = readStudy(item,library.byNumber.get(item.study.number),undefined,proof.source?.line ?? -1);
    assert.equal(line.setup(0),item.study.setup);
    assert.equal(moveCode(line.moves[0]),item.study.main.slice(0,4));
    const reference = moves.filter(m=>line.follow(0,m)!==undefined);
    assert.deepEqual(new Set(reference),new Set(item.firstMoves),problemKey(item));
    for (const code of moves) {
      const answer = grade(item,code,0);
      if (proof.moves[code]===undefined || proof.outcome<0) assert.equal(answer.verdict,'unknown');
      else assert.equal(answer.verdict,proof.moves[code]===proof.outcome?'kept':'dropped');
      if (proof.source?.line>=0 && reference.includes(code)) assert.equal(answer.reference,'variation');
    }
    if (library.verified.includes(item)) {
      assert.ok(proof.complete && proof.outcome>=0);
      assert.ok(moves.some(c=>grade(item,c,0).verdict==='dropped'));
    }
  }
});

test('deeply verified wins supersede old estimates while unresolved moves stay outside the score',()=>{
  for (const n of [88,278,280]) {
    const p=at(n);
    assert.ok(p.proof.complete && library.verified.includes(p));
    assert.equal(p.proof.outcome,1);
    assert.equal(scores.estimates[p.id],undefined);
  }
  assert.equal(grade(at(88),'7253',0).verdict,'kept');
  assert.equal(grade(at(88),'4131',0).actual,0);
  assert.equal(Object.values(at(88).proof.moves).filter(v=>v===1).length,9);
  assert.deepEqual(Object.keys(at(280).proof.moves).filter(c=>at(280).proof.moves[c]===1),['0555']);
  const q=at(281);
  const line=grade(q,'1545',0), risk=grade(q,'1555',0), loss=grade(q,'1535',0);
  assert.match(estimateText(scores,pack.sha256,line),/红方视角.*cp/);
  assert.equal(estimateText(scores,pack.sha256,risk),undefined);
  assert.equal(loss.actual,-1);
  assert.equal(loss.expected,undefined);
  assert.equal(summarize([line,risk,loss]).known,0);
});

test('proofs of individual replies and teacher estimates never decide an open root or change blind results',()=>{
  assert.equal(scores.sha256,pack.sha256);
  assert.ok(Object.keys(scores.estimates).length);
  const attempts=[];
  for (const [id,moves] of Object.entries(pack.successors??{})) {
    const p=library.byId.get(id);
    assert.ok(!p.proof && !library.verified.includes(p));
    const legalMoves=legal(p);
    assert.ok(Object.keys(moves).length<legalMoves.length);
    for (const [code,value] of Object.entries(moves)) {
      assert.ok(legalMoves.includes(code) && [-1,0].includes(value));
      const answer=grade(p,code,1);
      assert.equal(answer.actual,value);
      assert.equal(answer.expected,undefined);
      assert.equal(estimateText(scores,pack.sha256,answer),undefined);
      attempts.push(answer);
    }
  }
  for (const [id,estimates] of Object.entries(scores.estimates)) {
    const p=library.byId.get(id);
    assert.equal(p.pieces,5);
    assert.ok(!library.verified.includes(p));
    const moves=legal(p);
    for (const [code,[unit,a,b]] of Object.entries(estimates)) {
      assert.ok(moves.includes(code));
      const answer=grade(p,code,1);
      assert.equal(answer.actual,undefined);
      const text=estimateText(scores,pack.sha256,answer);
      assert.match(text,unit==='mate'?/尚未证明/:/仅供参考/);
      assert.equal(estimateText(scores,'different',answer),undefined);
      assert.equal(estimateText(scores,pack.sha256,{...answer,actual:0}),undefined);
      assert.equal(estimateText(scores,pack.sha256,{...answer,verdict:'kept'}),undefined);
      assert.equal(Math.sign(a),Math.sign(b));
      attempts.push(answer);
    }
  }
  assert.ok(attempts.every(a=>a.verdict==='unknown' && !recordAttempt(undefined,a).review));
  assert.equal(summarize(attempts).known,0);
  assert.equal(summarize(attempts).unknown,attempts.length);
});

test('teacher estimates use the mover perspective and reject incompatible pairs',()=>{
  const answer={id:'b123',code:'0123',verdict:'unknown'};
  const text=values=>estimateText({...scores,estimates:{b123:{'0123':values}}},pack.sha256,answer);
  assert.match(text(['mate',-4,-5]),/红方有杀.*4 和 5/);
  assert.equal(estimateText({...scores,estimates:{b123:{'0123':['mate',-4,-5]}}},pack.sha256,answer,true),undefined);
  assert.match(text(['mate',12,12]),/均报黑方 12 回合杀/);
  assert.match(text(['cp',-40,-51]),/黑方视角.*-40、-51/);
  for (const pair of [['cp',1,0],['mate',0,0],['cp',-1,1],['other',1,1],['mate',Infinity,1]]) assert.equal(text(pair),undefined);
});

test('grading separates multi-solution outcomes, unproven alternatives, variations and skips',()=>{
  const p = at(42);
  const main = grade(p,'5745',101);
  const other = grade(p,'5776',299);
  const loss = grade(p,'5736',200);
  assert.deepEqual([main.reference,other.reference,main.verdict,other.verdict,loss.verdict],['main','other','kept','kept','dropped']);
  assert.equal(grade(at(47),'0324',1).reference,'variation');
  const unknown = at(4);
  assert.equal(grade(unknown,unknown.mainMoves[0],1).verdict,'unknown');
  const offBook = legal(unknown).find(m=>!unknown.firstMoves.includes(m));
  assert.ok(offBook);
  assert.deepEqual(summarize([main,other,loss,grade(unknown,offBook,200),grade(at(1),'5949',200),grade(p,null,999)]),
    {total:6,played:5,skipped:1,known:4,kept:3,unknown:1,wins:3,retainedWins:2,draws:1,retainedDraws:1,main:2,matched:2,averageMs:200});
  assert.equal(summarize([grade(p,null,100)]).averageMs,null);
  const fork=grade(at('42.-1.4'),'5361',200);
  assert.equal(fork.reference,'variation');
  assert.equal(fork.verdict,'dropped');
});

test('seeds are reproducible and choose distinct sources before repeating a game',()=>{
  for (const suite of ['verified','book','win','draw']) {
    const pool = poolFor(library,suite);
    const sequence = selectQuestions(pool,10000,123);
    assert.deepEqual(sequence,selectQuestions(pool,pool.length,123));
    assert.notDeepEqual(sequence,selectQuestions(pool,pool.length,124));
    assert.deepEqual(new Set(sequence),new Set(pool));
    const sources = new Set(pool.map(p=>p.study.number));
    assert.deepEqual(new Set(sequence.slice(0,sources.size).map(p=>p.study.number)),sources);
    assert.deepEqual(selectQuestions(pool,10,123),sequence.slice(0,10));
  }
  assert.throws(()=>selectQuestions(library.verified,0.5,1),RangeError);
  assert.deepEqual(selectQuestions([],10,1),[]);
});

test('short mixed tests sample diverse sources without mirrored repeats and include defense',()=>{
  assert.equal(at('44.-1.4').symmetryKey,at('47.-1.6').symmetryKey);
  for (const pool of [library.verified,library.problems]) {
    for (const seed of [0,1,2,3,4,100,1234,0xffffffff]) {
      const questions=selectQuestions(pool,20,seed);
      assert.equal(new Set(questions.map(p=>p.study.number)).size,20);
      assert.equal(new Set(questions.map(p=>p.symmetryKey)).size,20);
      for(let i=0;i<20;i+=5) assert.equal(questions.slice(i,i+5).filter(p=>p.objective==='draw').length,1);
    }
  }
});

test('same-set comparisons require identical question order and compare only shared observations',()=>{
  const p=at(42),q=at(4),r=at(1);
  const before={player:'js',budget:200,suite:'book',seed:1,
    answers:[grade(p,'5736',201),grade(q,q.mainMoves[0],156),grade(r,'5949',170)]};
  const current={player:'human',suite:'book',seed:1,
    answers:[grade(p,'5776',1500),grade(q,q.mainMoves[0],2010),grade(r,null,200)]};
  assert.deepEqual(compareTests(before,current),{player:'js',budget:200,played:2,known:1,priorKept:0,kept:1,priorMatched:1,matched:1});
  assert.equal(compareTests(before,{...current,suite:'verified'}),undefined);
  assert.equal(compareTests(before,{...current,answers:current.answers.toReversed()}),undefined);
  assert.equal(compareTests(before,{...current,answers:current.answers.slice(0,2)}),undefined);
});

test('a malformed report cannot prevent loading valid local progress',()=>{
  const p=at(42);
  const progress={[p.id]:{attempts:2,favorite:true,last:grade(p,'5776',140)}};
  const book=readNotebook(JSON.stringify({progress:{...progress,invalid:null},lastTest:{player:'js',suite:'book',answers:{}},
    recent:{id:p.id},comparison:{kept:5}}));
  assert.deepEqual(book.progress,progress);
  assert.equal(book.lastTest,undefined);
  assert.equal(book.comparison,undefined);
  assert.equal(book.recent,undefined);
  assert.throws(()=>readNotebook('{bad'));
});

test('practice and tests start at the right diagram, without carrying notes, future moves or earlier history',()=>{
  const child = at('1.-1.5');
  const origin = library.byNumber.get(1);
  const notes = {main:{5:'起点',6:'主线'},branches:[{1:'变着'}]};
  const line = readStudy(child,origin,notes,-1);
  assert.deepEqual(line.choices(0).map(c=>c.lineIndex),[-1,0]);
  assert.equal(line.note(0),'起点');
  assert.equal(line.note(1),'主线');
  assert.equal(line.follow(0,'4150'),0);
  const fork = readStudy(child,origin,notes,0);
  assert.equal(fork.note(1),'变着');
  const prefix = matchPrefix(child,fork.moves.slice(0,1));
  assert.deepEqual(prefix,{format:'xiangqi-record',version:1,initialTurn:'black',setup:child.study.setup,
    turn:'red',cursor:1,moves:[['black',4,1,5,0]]});
});

test('all four orientations preserve legality, scores and first-player perspective without changing the study',()=>{
  for (const item of library.verified) {
    const {setup,turn} = item.study;
    for (const mirror of [false,true]) for (const swap of [false,true]) {
      const {id,move} = orient(setup,turn,mirror,swap);
      const nextTurn = swap ? opposite(turn) : turn;
      const board = readBoard(id.slice(1));
      assert.equal(orient(id.slice(1),nextTurn,mirror,swap).id,item.id);
      assert.deepEqual(new Set(inspectHintPosition(board,nextTurn==='red').moves.map(codeOf)),
        new Set(Object.keys(item.proof.moves).map(move)));
      const hit = lookupEndgame(library,board,nextTurn,[],[]);
      assert.ok(hit,problemKey(item));
      assert.equal(hit.outcome,item.proof.outcome,problemKey(item));
      assert.equal(item.proof.moves[move(hit.code)],hit.outcome,problemKey(item));
    }
  }
});

test('every suggestion is a legal engine move, and direct choices always have a complete proof',()=>{
  const {positions}=indexStudies(pack.studies);
  let direct=0,ordering=0;
  for (const id of positions.keys()) {
    const setup=id.slice(1),turn=id[0]==='r'?'red':'black';
    const board=readBoard(setup);
    const advice=lookupEndgame(library,board,turn,[],[]);
    if (!advice) continue;
    assert.ok(inspectHintPosition(board,turn==='red').moves.map(codeOf).includes(advice.code));
    assert.equal(asKey(advice.code),advice.key);
    if (advice.outcome===undefined) {ordering++;continue;}
    direct++;
    assert.ok([false,true].some(swap=>[false,true].some(mirror=>{
      const view=orient(setup,turn,mirror,swap);
      const proof=pack.proofs[view.id];
      return proof?.complete && proof.outcome===advice.outcome && proof.moves[view.move(advice.code)]===advice.outcome;
    })));
  }
  assert.ok(direct>=library.verified.length && ordering>11000);
});

test('live ordering checks side, sole main move, bans, previous positions, and a resumed checking loop',()=>{
  const {setup} = at(42).study;
  const board = readBoard(setup);
  assert.deepEqual(lookupEndgame(library,board,'red',[],[]),{code:'5776',key:asKey('5776'),outcome:1});
  assert.equal(lookupEndgame(library,board,'black',[],[]),undefined);
  assert.equal(lookupEndgame(library,board,'red',[],[asKey('5776')]),undefined);
  assert.equal(lookupEndgame(library,readBoard(at(377).study.setup),'red',[],[]),undefined);
  const before=readBoard(afterMove(setup,'6482'));
  const preceding={before,turn:'black',move:movePoints('8264')};
  const normal=lookupEndgame(library,board,'red',[preceding],[]);
  assert.equal(normal?.outcome,undefined);
  assert.equal(normal?.code,'5745');
  before[4][6]=7;
  assert.equal(lookupEndgame(library,board,'red',[preceding],[])?.outcome,1);
  const turn = 'black';
  let start = '000000000/000c00000/000000000/000000000/e00000001/007000000/700000000/000800000/d00050000/000000000';
  let pieces = decodeSetup(start);
  const history = [];
  for (const code of '3738 4849 3839 4948 3938 4849 0828 8444'.split(' ')) {
    const {from,to} = movePoints(code);
    const step = advanceBoard({pieces,turn:history.length%2 ? 'red' : turn},from,to);
    pieces=step.pieces; history.push(step.snapshot);
    start=afterMove(start,code);
  }
  const example = createLibrary({version:1,studies:[{setup:start,turn,number:1,main:'3839',result:'*'}]});
  assert.equal(lookupEndgame(example,readBoard(start),turn,[],[])?.key,asKey('3839'));
  assert.equal(lookupEndgame(example,readBoard(start),turn,history,[]),undefined);
  const looping = {setup:'000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000',
    turn:'red',number:1,main:'4333304033434030'.repeat(3),result:'*'};
  const subset = createLibrary({version:1,studies:[looping]});
  const line = readStudy(subset.problems[0],looping,undefined,-1);
  assert.equal(line.moves.length,12);
  assert.equal(line.bans(8).get(asKey('4333')),'长将');
  assert.equal(line.drillEnd,8);
  const stopped={...looping,main:looping.main.slice(0,32)};
  assert.equal(readStudy(subset.problems[0],stopped,undefined,-1).bans(8).get(asKey('4333')),'长将');
});

test('the explicit engine receives only an unassisted diagram, rejects assisted/illegal results and never switches sides',async()=>{
  const {setup,turn} = at(42).study;
  const {signal} = new AbortController();
  const reply = {best:{fx:5,fy:7,tx:4,ty:5,score:37,depth:8},timing:{path:'cpp',workers:1,searchMs:195,nodes:257}};
  const unexpected = ()=>assert.fail('must not switch engines');
  const seen = [];
  const run = result=>blindMove('cpp',setup,turn,200,signal,async input=>{seen.push(input);return result;},unexpected);
  assert.deepEqual(await run(reply),{code:'5745',elapsedMs:195,depth:8,nodes:257});
  assert.deepEqual(seen[0],{board:readBoard(setup),red:true,cppThreads:1,gameplaySearch:true,book:false,
    timeMs:200,blindTest:true,cloudBook:undefined});
  for (const timing of [{workers:2},{graph:{}},{tablebase:{outcome:1,distance:1}},{teacherHint:'5745'},{endgameHint:0},{book:'chessdb-endgame'},{searchMs:NaN}]) {
    await assert.rejects(run({...reply,timing:{...reply.timing,...timing}}));
  }
  await assert.rejects(run({...reply,best:{...reply.best,tx:5,ty:6}}));
  await assert.rejects(blindMove('cpp',setup,turn,200,signal,null,unexpected),/未安装/);
  const js = await blindMove('js',setup,turn,200,signal,unexpected,async input=>({
    best:chineseChessAI(input.board,input.red,{...input,maxDepth:2,timeLimit:200}),timing:{path:'worker',searchMs:100}}));
  assert.ok(legal(at(42)).includes(js.code));
});

test('serialized notebook writes preserve favorites, manual review and last report, without counting engine tests',async()=>{
  const p=at(42), second=at(4);
  const wrong=grade(p,'5736',100), right=grade(p,'5776',200);
  assert.equal(recordAttempt({attempts:0,review:true},grade(second,second.firstMoves[0],1)).review,true);
  await loadNotebook();
  await Promise.all([toggleFlag(p.id,'favorite'),savePractice(wrong),saveNotes({42:{title:'测试'}})]);
  const key=`xiangqi.endgames.v1.${pack.sha256}`;
  const load=()=>JSON.parse(data.get(key));
  const filter=(type,category='',query='')=>filterProblems(library,load().progress,type,category,query);
  assert.deepEqual(filter('favorite'),[p]);
  assert.deepEqual(filter('review'),[p]);
  assert.deepEqual(filter('all','马','42'),[p]);
  assert.deepEqual(filter('all','','255'),[at(254)]);
  assert.equal(filter('unplayed').length,568);
  const run={player:'js',suite:'verified',seed:1,answers:[right,grade(second,null,0)]};
  await saveTest(run);
  assert.equal(load().progress[p.id].attempts,1);
  assert.deepEqual(filter('review'),[p]);
  await saveTest({...run,player:'human'});
  assert.deepEqual(filter('review'),[]);
  assert.deepEqual(filter('favorite'),[p]);
  assert.equal(load().progress[p.id].attempts,2);
  assert.equal(load().progress[second.id],undefined);
  assert.equal(load().lastTest.player,'human');
  assert.equal(load().comparison.player,'js');
  assert.deepEqual(readNotebook(data.get(key)),load());
  assert.equal(load().recent,p.id);
  assert.deepEqual(JSON.parse(data.get(key+'.notes')),useNotebook().notes);
});

if (process.env.CBL_ENDGAME_FILE) test('source checksum and commentary agree with every built-in study',()=>{
  const file=readFileSync(process.env.CBL_ENDGAME_FILE);
  assert.equal(createHash('sha256').update(file).digest('hex'),pack.sha256);
  const notes=extractNotes(file,pack);
  assert.equal(Object.keys(notes).length,570);
  assert.ok(Buffer.byteLength(JSON.stringify(notes))<2*1024*1024);
  assert.ok(notes[1].main[0]);
  assert.ok(Object.values(notes).some(item=>item.branches?.some(v=>v && Object.keys(v).length)));
  const wrong={...pack,studies:[{...pack.studies[0],main:'5948'}]};
  assert.throws(()=>extractNotes(file,wrong),/第 1 局与题库不符/);
});
