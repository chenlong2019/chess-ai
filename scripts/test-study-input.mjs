import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { INITIAL_RED_BOTTOM_BOARD, MATE_SCORE, positionHash } from '../src/xiangqi/engine/chess-ai.js';
import { reversibleHistory } from '../src/xiangqi/engine/draw.js';
import { moveKey, repetitionBans } from '../src/xiangqi/engine/repetition.js';
import { defaultAILevel, editMoveTime, effectiveMoveTimeMs, levelMoveTimesMs, moveTimePresets,
  newGameMoveTime, quickMoveMs, sampleSummary, selectedMoveTime, waitForTurnTime } from '../src/xiangqi/moveTime.ts';

// Only mount-free record helpers are exercised, so native device services
// need not be loaded in the Node test process.
const nativeImports = {
  'react-native': 'export const AppState={}, Platform={}',
  '@react-native-async-storage/async-storage': 'export default {}',
  './analysisClient': `export * from '${new URL('../src/xiangqi/analysisClient.web.ts', import.meta.url).href}';
    export let requestReviewSearch; export const setSearch = fn => { requestReviewSearch = fn; };`,
  './useGameAudio': 'export const useGameAudio=null',
};
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (/(?:useGame|analysisEngine|reviewAnalysis)\.ts$/.test(context.parentURL) && Object.hasOwn(nativeImports,specifier)) {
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
const { restoreGameRecord, restoreGameSession, rematchWithSwappedEngines, advanceStudyReview, reviewCheckNotice, ponderChildInput, undoGameMove, endgameMatch, serializeRecord } =
  await import('../src/xiangqi/useGame.ts');
const { recordLine,parseRecordText } = await import('../src/xiangqi/recordFormat.ts');
const { startArena,stepArena,arenaRecord,arenaSlots,defaultArena,standings,nextRole,configError } = await import('../src/xiangqi/arena.ts');
const { arenaReport,arenaReportText } = await import('../src/xiangqi/arenaReport.ts');
const { setSearch } = await import('data:text/javascript,' + encodeURIComponent(nativeImports['./analysisClient']));
const { analyzeReviewLine, analyzeReviewPosition, defaultTrendTimeMs } = await import('../src/xiangqi/reviewAnalysis.ts');
const { reviewTrendMove } = await import('../src/xiangqi/trendMove.ts');
const { buildTrendReport, trendMainLine, trendReportText, redScoreLabel } = await import('../src/xiangqi/trendReport.ts');
hooks.deregister();
process.env.EXPO_PUBLIC_PIKAFISH_URL = 'http://pikafish.test';

const point = (col, row) => ({col, row});
const piece = (kind, color, col, row) => ({kind,color,id:kind+col+row,at:point(col,row)});
const kings = [piece('king','red',4,9),piece('king','black',3,0)];

function mateFixture(human) {
  const ai = human === 'black' ? 'red' : 'black';
  const at = (x,y) => human === 'black' ? [x,y] : [8-x,9-y];
  const pieces = [piece('king',ai,...at(3,9)),piece('king',human,...at(4,0)),
    piece('rook',ai,...at(5,1)),piece('rook',ai,...at(1,2)),piece('rook',human,...at(0,7))];
  const setup = encode(pieces).map(row => row.map(n => n.toString(16)).join('')).join('/');
  const moves = [[human,...at(0,7),...at(1,7)],[ai,...at(1,2),...at(4,2)]];
  const record = {format:'xiangqi-record',version:1,setup,initialTurn:human,turn:human,cursor:2,
    moves,result:ai==='red'?'1-0':'0-1',annotations:{0:'起点',2:'终局'}};
  return {ai,pieces,record,settings:{[human]:'human',[ai]:'ai',soundEffects:false}};
}

const searched = (fx,fy,tx,ty,score=38,depth=9) =>
  ({best:{fx,fy,tx,ty,score,depth}, timing:{path:'cpp',searchMs:312,nodes:5698}});

test('endgame matches restore only the displayed prefix and retain engine choices and rule history',()=>{
  for (const player of ['red','black']) {
    const {record}=mateFixture(player);
    const preferences={redEngine:'js',blackEngine:'cpp',localEndgame:false,moveTimeMs:2300,cppThreads:2};
    const prefix={...record,cursor:1,pgnHeaders:{Title:'irrelevant'},variations:[{parent:-1,start:0,moves:record.moves}]};
    const original=structuredClone(prefix);
    const game=endgameMatch(prefix,player,preferences);
    const saved=JSON.parse(serializeRecord(game,null));
    assert.deepEqual(prefix,original);
    assert.ok(game.created && !game.selfplayOpening && !game.sound && !game.archived);
    assert.equal(game.turn,record.moves[1][0]);
    assert.equal(game.settings[player],'human');
    assert.equal(game.settings[game.turn],'ai');
    assert.equal(game.settings.flipped,player==='black');
    for (const [name,value] of Object.entries(preferences)) assert.equal(game.settings[name],value);
    assert.deepEqual(saved.moves,[record.moves[0]]);
    assert.deepEqual(saved.annotations,{});
    assert.ok(!saved.result && !saved.variations && !saved.pgnHeaders);
    assert.deepEqual(reversibleHistory(encode(game.pieces),game.turn,game.history).moves,[record.moves[0].slice(1).join('')]);
    assert.throws(()=>endgameMatch(record,player,preferences),/已结束/);
    assert.throws(()=>endgameMatch({...prefix,cursor:3},player,preferences),/手数/);
    assert.throws(()=>endgameMatch({...prefix,initialTurn:game.turn},player,preferences),/第 1 手无效/);
  }
});

test('a live endgame cannot continue beyond a drawn prefix or through an illegal long check',()=>{
  const setup='000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000';
  const match=(line,count)=>endgameMatch({setup,initialTurn:'red',cursor:count,
    moves:Array.from({length:count},(_,i)=>[i%2?'black':'red',...Array.from(line[i%4],Number)])},'red',{});
  const quiet=['4344','3031','4443','3130'];
  assert.equal(match(quiet,7).history.length,7);
  assert.throws(()=>match(quiet,8),/已结束/);
  assert.throws(()=>match(quiet,9),/已和棋/);
  assert.throws(()=>match(['4333','3040','3343','4030'],9),/第 9 手无效/);
});

test('resume merges older settings and remembers valid per-side engine overrides', () => {
  const {record,settings} = mateFixture('red');
  const session = {id:'old',body:JSON.stringify(record),settings};
  const preferences = {...settings,redEngine:'js',blackEngine:'cpp'};
  assert.deepEqual(restoreGameSession(session,preferences).settings,preferences);
  const overrides = {...settings,redEngine:'cpp',blackEngine:'unknown'};
  assert.deepEqual(restoreGameSession({...session,settings:overrides},preferences).settings,
    {...settings,redEngine:'cpp',blackEngine:'auto'});
  assert.deepEqual(restoreGameSession(session,settings).settings,{...settings,redEngine:'auto',blackEngine:'auto'});
});

test('resuming a game restores score visibility independently of the candidate panel', () => {
  const {record,settings} = mateFixture('red');
  for (const candidatePanel of [true,false]) {
    const session = {id:'game',body:JSON.stringify(record),settings:{...settings,candidatePanel}};
    for (const showScore of [true,false]) {
      const preferences = {...settings,candidatePanel:!candidatePanel,showScore};
      const legacy = restoreGameSession(session,preferences).settings;
      assert.equal(legacy.candidatePanel,candidatePanel);
      assert.equal(legacy.showScore,showScore);
      const saved = {...session,settings:{...session.settings,showScore:!showScore}};
      const restored = restoreGameSession(saved,preferences).settings;
      assert.equal(restored.candidatePanel,candidatePanel);
      assert.equal(restored.showScore,!showScore);
    }
  }
});

test('swapped rematch reuses the custom start, first player, clock and threads without changing the archive', () => {
  for (const first of ['red','black']) {
    const {record} = mateFixture(first);
    const settings = {red:'ai',black:'ai',redEngine:'js',blackEngine:'cpp',moveTimeMs:2700,customMoveTime:true,cppThreads:2};
    const game = restoreGameSession({body:JSON.stringify(record),id:'match-1',archived:true,settings},{});
    game.samples = [{ply:1,turn:first}];
    const before = structuredClone(game);
    const next = rematchWithSwappedEngines(game);
    assert.notEqual(next.id,game.id);
    assert.equal(next.turn,first);
    assert.deepEqual(encode(next.pieces),game.history[0].before);
    assert.deepEqual(next.settings,{...settings,redEngine:'cpp',blackEngine:'js'});
    assert.deepEqual(next.samples,[]);
    assert.deepEqual(next.history,[]);
    assert.deepEqual(next.annotations,{});
    assert.ok(next.created && !next.archived && !next.resigned && !next.recordResult);
    assert.deepEqual(game,before);
  }
});

test('self analysis predicts a reply to the suggested move, preserving only the displayed branch history', async t => {
  const pieces=[...kings,piece('rook','red',1,7),piece('rook','black',7,2)];
  const setup=encode(pieces).map(row=>row.map(n=>n.toString(16)).join('')).join('/');
  const {restored}=restoreGameRecord({format:'xiangqi-record',version:1,setup,initialTurn:'red',turn:'red',cursor:2,
    moves:[['red',1,7,1,6],['black',7,2,7,3]]},{},'replay');
  const original=structuredClone(restored);
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const events=[];
  setSearch(async input=>{
    if(input.red) {
      events.push('reply');
      assert.equal(input.ply,2);
      assert.deepEqual(input.history,restored.history.map(step=>step.hash));
      assert.deepEqual(input.reversible.moves,['1716','7262']);
      assert.equal(input.board[2][7],0);
      assert.equal(input.board[2][6],encode(pieces)[2][7]);
      assert.equal(input.board[3][7],0);
      assert.ok(input.timeMs>0 && input.timeMs<=1000-now);
      return searched(1,6,1,5,-51);
    }
    events.push('root');
    assert.deepEqual(input.reversible.moves,['1716']);
    assert.ok(input.timeMs>0 && input.timeMs<1000);
    now+=input.timeMs;
    return searched(7,2,6,2,38);
  });
  const line=await analyzeReviewLine(restored,1,'normal',new AbortController().signal,
    first=>{ events.push('first');assert.equal(first.reply,undefined); });
  assert.deepEqual(events,['root','first','reply']);
  assert.deepEqual(line.move.to,point(6,2));
  assert.deepEqual(line.reply.move.from,point(1,6));
  assert.equal(line.redScore,-38);
  assert.deepEqual(restored,original);
});

test('self analysis reports terminal children without searching for a reply', async () => {
  for(const human of ['red','black']) {
    const {record,settings}=mateFixture(human);
    const {restored}=restoreGameRecord(record,settings,'replay');
    let calls=0;
    setSearch(async ()=>{ calls++;return searched(...record.moves[1].slice(1),MATE_SCORE-1); });
    const line=await analyzeReviewLine(restored,1,'normal',new AbortController().signal,()=>{});
    assert.equal(calls,1);
    assert.match(line.reply.terminal,/绝杀/);
    const end=await analyzeReviewLine(restored,2,'normal',new AbortController().signal,()=>assert.fail('no move'));
    assert.equal(calls,1);
    assert.match(end.terminal,/绝杀/);
    assert.equal(end.reply,undefined);
  }
});

test('an illegal reply preserves the first prediction, and cancellation between plies stops the child search', async () => {
  const root={pieces:[...kings,piece('rook','red',1,7),piece('rook','black',7,2)],turn:'red',history:[]};
  let calls=0;
  setSearch(async input=>{ calls++;return input.red ? searched(1,7,1,6) : searched(7,2,6,3); });
  const line=await analyzeReviewLine(root,0,'normal',new AbortController().signal,()=>{});
  assert.equal(calls,2);
  assert.deepEqual(line.move.to,point(1,6));
  assert.match(line.reply.error,/合法着法/);
  const request=new AbortController();
  await assert.rejects(analyzeReviewLine(root,0,'normal',request.signal,()=>request.abort()),{name:'AbortError'});
  assert.equal(calls,3);
});

test('each analysis level requests one timed C++ search with this ply’s history and returns a Red-oriented score', async () => {
  const {signal} = new AbortController();
  for (const human of ['black','red']) {
    const {record,settings} = mateFixture(human);
    const {restored} = restoreGameRecord(record,settings,'replay');
    const original = structuredClone(restored);
    const sign = human==='black' ? 1 : -1;
    for (const [mode,budget] of [['normal',1000],['deep',5000],['precise',60000]]) {
      let calls = 0;
      setSearch(async (input, active) => {
        calls++;
        assert.equal(active.aborted,false);
        assert.ok(input.timeMs > budget*0.65 && input.timeMs < budget);
        assert.equal(input.cppThreads,'auto');
        assert.equal(input.book,false);
        assert.equal(input.hintDepth,undefined);
        assert.equal(input.ply,1);
        assert.deepEqual(input.board,restored.history[1].before);
        assert.deepEqual(input.history,[restored.history[0].hash]);
        assert.deepEqual(input.reversible.moves,[record.moves[0].slice(1).join('')]);
        return searched(...record.moves[1].slice(1),MATE_SCORE-1,3);
      });
      const best = await analyzeReviewPosition(restored,1,mode,signal);
      assert.equal(calls,1);
      assert.equal(best.proven,true);
      assert.equal(best.redScore,sign*(MATE_SCORE-1));
      assert.equal(best.depth,3);
      assert.equal(best.elapsedMs,312);
      assert.equal(best.nodes,5698);
      assert.ok(studyBoardInput(restored,1,best.move.from).press(best.move.to).move);
      const end = await analyzeReviewPosition(restored,2,mode,signal);
      assert.equal(calls,1);
      assert.equal(end.redScore,sign*MATE_SCORE);
      assert.match(end.terminal,/绝杀/);
    }
    assert.deepEqual(restored,original);
  }
});

test('trend requests the exact per-position budget and validates custom times before searching', async t => {
  const root = {pieces:[...kings,piece('rook','red',6,5)],turn:'red',settings:{},history:[]};
  const {signal} = new AbortController();
  assert.equal(defaultTrendTimeMs,300);
  let now = 0;
  t.mock.method(performance,'now',()=>now);
  const requested = [];
  setSearch(async input => {
    requested.push(input.timeMs);
    now += input.timeMs + 35; // The bridge time should not consume the selected engine budget.
    return searched(6,5,6,4,42);
  });
  for (const ms of [defaultTrendTimeMs,50,525,1000,60000]) {
    const point = await analyzeReviewPosition(root,0,ms,signal);
    assert.equal(point.redScore,42);
  }
  for (const ms of [NaN,Infinity,-1,0,49,300.1,60001]) {
    await assert.rejects(analyzeReviewPosition(root,0,ms,signal),/每步用时/);
  }
  assert.deepEqual(requested,[300,50,525,1000,60000]);
});

test('trend grades the actual move against the previous position from either mover’s perspective', () => {
  const best = {from:point(1,9),to:point(2,7),name:'马8进7'};
  const cases = [[-30,'官招'],[0,'官招'],[1,'优'],[20,'优'],[21,'良'],[50,'良'],[51,'中'],[100,'中'],[101,'差'],[200,'差'],[201,'错']];
  for (const turn of ['red','black']) {
    const played = turn==='red' ? {from:point(7,9),to:point(6,7)} : {from:point(7,0),to:point(6,2)};
    const actual = {...played,name:turn==='red' ? '马2进3' : '马8进7'};
    const recommended = turn==='red' ? best : {from:point(1,0),to:point(2,2),name:'马2进3'};
    const history = [{turn,move:played,before:INITIAL_RED_BOTTOM_BOARD}];
    for (const [loss,grade] of cases) {
      const points = [{ply:0,redScore:30,move:recommended}, {ply:1,redScore:30 + (turn==='black' ? loss : -loss),move:played}];
      assert.deepEqual(reviewTrendMove(history,points,1),{best:loss<=0 ? actual : recommended,grade},turn+' loss '+loss);
      assert.equal(points[0].move,recommended,'preserve the engine recommendation');
    }
  }
  const points = [{ply:0,redScore:0,move:best}, {ply:1,redScore:-500}];
  assert.equal(reviewTrendMove([{turn:'red',move:{...best,from:point(3,9)}}],points,1).grade,'错');
  assert.equal(reviewTrendMove([{turn:'red',move:structuredClone(best)}],points,1).grade,'官招');
});

test('trend does not invent missing scores, follows forced replies, and treats mates as outcomes', () => {
  const best = {from:point(1,9),to:point(2,7),name:'马8进7'};
  const reply = {from:point(3,0),to:point(4,0),name:'将4平5'};
  const history = [{turn:'red',before:INITIAL_RED_BOTTOM_BOARD,move:{from:point(7,9),to:point(6,7)}},{turn:'black',move:reply}];
  const before = {ply:0,redScore:80,move:best};
  const forced = {ply:1,redScore:null,move:reply,forced:true};
  assert.equal(reviewTrendMove(history,[before],0),undefined);
  assert.equal(reviewTrendMove(history,[undefined,forced],1),undefined);
  assert.equal(reviewTrendMove(history,[{ply:0,terminal:'和棋',redScore:0}],1),undefined);
  assert.deepEqual(reviewTrendMove(history,[before],1),{best});
  assert.deepEqual(reviewTrendMove(history,[{...before,engine:'cpp'},{ply:1,redScore:-500,engine:'js'}],1),{best});
  assert.deepEqual(reviewTrendMove(history,[{...before,engine:'cpp'},{ply:1,redScore:80,engine:'js'}],1),{best});
  assert.deepEqual(reviewTrendMove(history,[before,forced],1),{best});
  assert.deepEqual(reviewTrendMove(history,[before,forced],2),{best:reply,grade:'官招'});
  assert.deepEqual(reviewTrendMove(history,[before,forced,{ply:2,redScore:0,terminal:'和棋'}],1),{best,grade:'中'});
  assert.deepEqual(reviewTrendMove(history,[before,forced,{ply:2,redScore:80}],1),
    {best:{...history[0].move,name:'马2进3'},grade:'官招'});
  const grade = (a,b) => reviewTrendMove(history,[{...before,redScore:a},{ply:1,redScore:b}],1).grade;
  assert.equal(grade(MATE_SCORE-2,MATE_SCORE-2),'官招');
  assert.equal(grade(MATE_SCORE-2,MATE_SCORE-300),'优');
  assert.equal(grade(MATE_SCORE-2,0),'错');
  assert.equal(grade(0,-MATE_SCORE+3),'错');
  assert.equal(grade(0,MATE_SCORE),'官招');
  assert.equal(grade(-MATE_SCORE+4,0),'官招');
});

test('report uses the same six grades as the board, keeps both choices and includes the last position', () => {
  const moves = [['red',7,7,4,7],['black',7,0,6,2],['red',7,9,6,7],['black',1,0,2,2],['red',0,6,0,5],['black',0,3,0,4]];
  const {restored} = restoreGameRecord({format:'xiangqi-record',version:1,turn:'red',moves}, {}, 'replay');
  const line = trendMainLine(restored);
  const red = {from:point(8,6),to:point(8,5),name:'兵1进1'};
  const black = {from:point(8,3),to:point(8,4),name:'卒9进1'};
  const points = [10,10,30,-20,80,-120,81].map((redScore,ply) => ({ply,redScore,engine:'cpp',depth:7,
    move:ply%2 ? black : red, nodes:333, elapsedMs:80, workers:2}));
  const build = () => buildTrendReport(line,'开局','auto',{points,timeMs:100,errors:{},analyzingPly:null});
  const report = JSON.parse(JSON.stringify(build()));
  assert.deepEqual(report.counts.all,{total:6,官招:1,优:1,良:1,中:1,差:1,错:1,未评级:0});
  assert.equal(report.counts.red.良,1);
  assert.equal(report.counts.black.错,1);
  assert.equal(report.positions[0].fen,'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1');
  assert.match(report.positions[6].fen,/ w - - 6 4$/);
  assert.equal(report.positions[6].first.iccs,'I3-I4');
  assert.equal(report.moves[0].played.iccs,'H2-E2');
  assert.deepEqual(report.moves[0].best,report.moves[0].played);
  assert.equal(report.moves[0].engineFirst.iccs,'I3-I4');
  assert.equal(report.moves[0].reason,'与首选同分');
  assert.deepEqual(report.moves.map(m=>m.moverChange),[0,-20,-50,-100,-200,-201]);
  assert.equal(report.progress.complete,true);
  assert.equal(report.positions[1].workers,2);
  assert.equal(report.positions[1].engine,'cpp');
  for (const m of report.moves) {
    const board = reviewTrendMove(restored.history,points,m.ply);
    assert.equal(m.grade,board.grade);
    assert.equal(m.best.name,board.best.name);
  }
  const markdown = trendReportText(report);
  assert.match(markdown,/炮2平5 H2-E2.*官招.*兵1进1 I3-I4/);
  assert.ok(markdown.includes(report.positions[6].fen));
  points[2].redScore = -50;
  const upgraded = build().moves[1];
  assert.equal(upgraded.moverChange,60);
  assert.equal(upgraded.grade,'官招');
  assert.equal(upgraded.best.xyxy,'7062');
  assert.equal(upgraded.engineFirst.xyxy,'8384');
  assert.equal(upgraded.reason,'实战评分更高');
});

test('report distinguishes partial results, failures, forced replies, fallback and terminal positions', async () => {
  const {record} = mateFixture('red');
  const {restored} = restoreGameRecord(record,{},'replay');
  const line = trendMainLine(restored);
  const first = {ply:0,move:{from:point(8,2),to:point(8,1),name:'车1进1'},redScore:72,engine:'cpp',depth:4};
  const forced = {ply:1,move:{...restored.history[1].move,name:'车8平5'},forced:true,redScore:null,depth:0};
  const terminal = await analyzeReviewPosition(restored,2,300,new AbortController().signal,'pikafish');
  const build = (points,errors={},analyzingPly=null) => buildTrendReport(line,'绝杀','auto',{points,timeMs:300,errors,analyzingPly});
  const partial = build([first],{1:'中断'});
  assert.equal(partial.counts.all.未评级,2);
  assert.equal(partial.progress.complete,false);
  assert.equal(partial.progress.completed,1);
  assert.equal(partial.progress.failures,1);
  assert.equal(partial.moves[0].best.iccs,'I7-I8');
  assert.equal(partial.moves[1].best,null);
  assert.equal(partial.positions[1].error,'中断');
  assert.equal(partial.positions[2].status,'未分析');
  assert.match(trendReportText(partial),/中断/);
  const refresh = build([first,forced,terminal],{0:'超时'});
  assert.equal(refresh.progress.complete,false);
  assert.equal(refresh.positions[0].status,'重算失败');
  assert.equal(refresh.positions[0].redScore,72);
  assert.equal(build([first,forced,terminal],{},0).positions[0].status,'重算中');
  const fallback = build([first,{...forced,forced:false,redScore:-900,engine:'js'}]);
  assert.equal(fallback.moves[0].grade,'未评级');
  assert.equal(fallback.moves[0].reason,'前后引擎不同');
  const full = build([first,forced,terminal]);
  assert.equal(full.positions[2].terminal,'黑胜 · 绝杀');
  assert.equal(redScoreLabel(full.positions[2].redScore),'黑必胜');
  assert.equal(full.moves[0].grade,'错');
  assert.equal(full.moves[0].comparisonPly,2);
  assert.equal(full.moves[0].redScoreAfter,null);
  assert.equal(full.moves[0].comparisonRedScore,-MATE_SCORE);
  assert.equal(full.moves[0].moverChange,null);
  assert.equal(full.moves[1].grade,'官招');
  assert.equal(full.moves[1].reason,'唯一合法着');
  assert.match(trendReportText(full),/黑胜 · 绝杀/);
  assert.equal(build([{...terminal,ply:0}]).moves[0].reason,'走前已终局');
});

test('report handles black starts, capture resets, empty records and header round numbers', () => {
  const setup = {format:'xiangqi-record',version:1,initialTurn:'black',turn:'red',moves:[['black',7,2,7,9]],
    pgnHeaders:{FEN:'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 0 15'}};
  const line = trendMainLine(restoreGameRecord(setup,{},'replay').restored);
  assert.match(line.positions[0].fen,/ b - - 0 15$/);
  assert.match(line.positions[1].fen,/ w - - 0 16$/);
  const empty = trendMainLine(restoreGameRecord({...setup,turn:'black',moves:[]},{},'replay').restored);
  const report = buildTrendReport(empty,'开局','js',{points:[],timeMs:50,analyzingPly:0,errors:{}});
  assert.equal(report.counts.all.total,0);
  assert.equal(report.positions.length,1);
  assert.equal(report.positions[0].status,'分析中');
  assert.ok(trendReportText(report).includes(empty.positions[0].fen));
});

test('Pikafish trend uses the legal line’s own score and depth after the long check at ply 96', async t => {
  const game = JSON.parse(readFileSync(new URL('../play/fairy-match-01/cpp-1000ms-red-fairy-d9.json', import.meta.url), 'utf8'));
  const {restored} = restoreGameRecord(game, {}, 'replay');
  const {signal} = new AbortController();
  const banned = {move:'7170',score:100000,matePlies:3,depth:19};
  const legal = {move:'7172',score:-168,depth:18};
  const requests = [];
  let candidates = [banned,legal];
  t.mock.method(globalThis,'fetch',async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return Response.json({...banned,threads:2,elapsedMs:300,candidates});
  });
  const run = () => analyzeReviewPosition(restored,96,300,signal,'pikafish');
  const result = await run();
  assert.equal(requests.length,1);
  const [request] = requests;
  assert.deepEqual(request.banned,[moveKey(7,1,7,0)]);
  assert.equal(request.timeMs,300);
  assert.equal(request.hints,true);
  assert.equal(request.multiPv,2);
  assert.equal(request.quick,true);
  assert.equal(request.pool,'play');
  assert.deepEqual(result.move.from,point(7,1));
  assert.deepEqual(result.move.to,point(7,2));
  assert.equal(result.depth,legal.depth);
  assert.equal(result.engine,'pikafish');
  assert.equal(result.redScore,legal.score);
  assert.equal(result.proven,false);
  const points = [];
  points[96] = result;
  assert.deepEqual(reviewTrendMove(restored.history,points,97).best,result.move,'never draw the banned long check');

  const line = trendMainLine(restored);
  const scan = {points,errors:{},timeMs:300,analyzingPly:null};
  const report = buildTrendReport(line,'长将','pikafish',scan);
  const position = report.positions[96];
  assert.equal(position.fen,'3a1k3/4a2R1/4b4/3N5/9/pp4B1p/5r3/9/4K4/9 w - - 16 49');
  assert.equal(position.workers,2);
  assert.equal(position.first.xyxy,'7172');
  assert.equal(position.banned[0].xyxy,'7170');
  assert.equal(position.banned[0].reason,'长将');
  assert.equal(report.moves[96].best.iccs,'H8-H7');
  const failed = buildTrendReport(line,'长将','pikafish',{...scan,points:[],errors:{96:'引擎中断'}});
  assert.deepEqual(failed.positions[96].banned,position.banned);
  assert.match(trendReportText(failed),/H8-H9 禁着（长将）/);

  // The imported game continues past the app's 60-ply draw. Do not borrow another ply's arrow there.
  for (let ply=140; ply<150; ply++) {
    points[ply] = await analyzeReviewPosition(restored,ply,300,signal,'pikafish');
    assert.match(points[ply].terminal,/连续60手未吃子/);
    assert.equal(reviewTrendMove(restored.history,points,ply+1),undefined);
  }
  assert.equal(requests.length,1);

  candidates = [banned,{...legal,depth:0}];
  await assert.rejects(run(),/Pikafish.*合法着法/);
  // A malformed single-PV result must identify Pikafish, even on the shared cpp path.
  await assert.rejects(analyzeReviewPosition(restored,0,300,signal,'pikafish'),/Pikafish 未返回已完成搜索的合法着法/);
});

test('trend cancellation and timeout both stop the underlying search even if it never responds', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(performance,'now',()=>0);
  const root = {pieces:[...kings,piece('rook','red',6,5)],turn:'red',settings:{},history:[]};
  let active;
  setSearch((_input,signal) => { active = signal; return new Promise(()=>{}); });
  const controller = new AbortController();
  const single = analyzeReviewPosition(root,0,300,controller.signal);
  controller.abort();
  assert.equal(active.aborted,true);
  await assert.rejects(single,{name:'AbortError'});
  const timeout = analyzeReviewPosition(root,0,300,new AbortController().signal);
  t.mock.timers.tick(300);
  assert.equal(active.aborted,false);
  t.mock.timers.tick(500);
  assert.equal(active.aborted,true);
  await assert.rejects(timeout,/超时/);
});

test('draws, stalemates and forced replies finish immediately without inventing a score', async () => {
  setSearch(() => assert.fail('rule result launched an engine search'));
  const {signal} = new AbortController();
  const stale = {pieces:[piece('king','red',3,9),piece('king','black',4,0),piece('rook','red',5,1)],turn:'black',settings:{},history:[]};
  for (const [review,reason] of [[{...stale,pieces:kings},/和棋/],[stale,/困毙/]]) {
    const result = await analyzeReviewPosition(review,0,'precise',signal);
    assert.match(result.terminal,reason);
    assert.equal(result.move,undefined);
  }
  const forced = {...stale, pieces:[piece('king','red',3,9),piece('king','black',4,0),piece('rook','red',4,7)]};
  const result = await analyzeReviewPosition(forced,0,'precise',signal);
  assert.equal(result.forced,true);
  assert.equal(result.redScore,null);
  assert.deepEqual(result.move.to,point(5,0));
  const forcedDraw = {...stale,pieces:[...kings,piece('pawn','red',3,1)]};
  // The red general covers the escape file. Capturing the checking pawn removes the last attacking piece.
  const drawn = await analyzeReviewPosition(forcedDraw,0,'precise',signal);
  assert.equal(drawn.proven,true);
  assert.equal(drawn.redScore,0);
});

test('unavailable, incomplete or illegal engine results never become a review score', async () => {
  const root = {pieces:[...kings,piece('rook','red',6,5)],turn:'red',settings:{},history:[]};
  const {signal} = new AbortController();
  setSearch(async () => { throw Error('离线'); });
  await assert.rejects(analyzeReviewPosition(root,0,'normal',signal,'cpp'), /离线/);
  for (const result of [searched(6,5,6,4,42,0), searched(6,5,5,4), {...searched(6,5,6,4),timing:{path:'sync'}}]) {
    setSearch(async () => result);
    await assert.rejects(analyzeReviewPosition(root,0,'normal',signal,'cpp'), /C\+\+ 未返回已完成搜索的合法着法/);
  }
  const graph = searched(6,5,6,4,0,0);
  graph.timing.graph = {positions:12, distance:null, cached:true};
  setSearch(async () => graph);
  const exact = await analyzeReviewPosition(root,0,'normal',signal);
  assert.ok(exact.proven && exact.depth === 0 && exact.redScore === 0);
});

test('cancellation and all three wall-clock deadlines also stop an unresponsive engine', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const root = {pieces:[...kings,piece('rook','red',6,5)],turn:'red',settings:{},history:[]};
  let active;
  setSearch((_input, signal) => { active = signal; return new Promise(() => {}); });
  const cancelled = new AbortController();
  const pending = analyzeReviewPosition(root,0,'deep',cancelled.signal);
  cancelled.abort();
  assert.equal(active.aborted,true);
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(analyzeReviewPosition(root,0,'deep',cancelled.signal),{name:'AbortError'});
  for (const [mode,budget] of [['normal',1000],['deep',5000],['precise',60000]]) {
    const pending = analyzeReviewPosition(root,0,mode,new AbortController().signal);
    t.mock.timers.tick(budget);
    assert.equal(active.aborted,true);
    await assert.rejects(pending,/超时/);
  }
});

test('a completed mate wins a deadline race while a late ordinary score is discarded', async t => {
  const root = {pieces:[...kings,piece('rook','red',6,5)],turn:'red',settings:{},history:[]};
  let clock = 0;
  t.mock.method(performance,'now',() => clock);
  const {signal} = new AbortController();
  for (const score of [MATE_SCORE-5,42]) {
    setSearch(async () => { clock += 1050; return searched(6,5,6,4,score,3); });
    const result = analyzeReviewPosition(root,0,'normal',signal);
    if (score===42) await assert.rejects(result,/超时/);
    else assert.equal((await result).proven,true);
  }
});

test('undoing an AI checkmate restores the human decision and preserves the finished record', () => {
  for (const human of ['black', 'red']) {
    const {ai,pieces,record,settings} = mateFixture(human);
    const {restored} = restoreGameRecord(record,settings);
    assert.equal(reviewCheckNotice(restored,2),'绝杀');
    for (const archived of [false,true]) {
      const mate = {...restored,archived};
      const resumed = undoGameMove(mate,true);
      assert.notEqual(resumed.id,mate.id);
      assert.equal(resumed.archived,false);
      assert.equal(resumed.created,true);
      assert.equal(resumed.turn,human);
      assert.equal(resumed.history.length,0);
      assert.deepEqual(encode(resumed.pieces),encode(pieces));
      assert.equal(reviewCheckNotice(resumed,0),null);
      assert.deepEqual(resumed.annotations,{0:'起点'});
      assert.equal(resumed.recordResult,undefined);
      assert.equal(mate.history.length,2);
      assert.equal(mate.recordResult,record.result);
    }
    const humanWin = restoreGameRecord(record,{...settings,[human]:'ai',[ai]:'human'}).restored;
    const takeBack = undoGameMove(humanWin,true);
    assert.deepEqual(takeBack.history,humanWin.history.slice(0,1));
    assert.equal(takeBack.turn,ai);
    assert.strictEqual(undoGameMove(humanWin,false),humanWin);
    assert.equal(undoGameMove(restored,false).id,restored.id);
    const resigned = {...restored,resigned:human};
    assert.strictEqual(undoGameMove(resigned,true),resigned);
  }
});

test('resuming a checkmated session preserves the original move owners across player setting changes', () => {
  const {record,settings} = mateFixture('black');
  const saved = {body:JSON.stringify(record),settings,id:'finished',archived:true};
  const legacy = restoreGameSession(saved,{});
  assert.deepEqual(legacy.history.map(step => step.computer),[false,true]);
  assert.equal(undoGameMove(legacy,true).history.length,0);

  // Black was AI when its only move was made, then changed to human before red delivered mate.
  const restored = restoreGameSession({...saved,computerMoves:[true,true]},{});
  assert.deepEqual(restored.history.map(step => step.computer),[true,true]);
  assert.equal(reviewCheckNotice(restored,restored.history.length),'绝杀');
  assert.strictEqual(undoGameMove(restored,true),restored);
});

test('quick moves take 200 ms from the start of the turn, including lookup time', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  t.mock.method(performance, 'now', () => Date.now());
  const {signal} = new AbortController();
  for (const lookupMs of [0, 47, 199, 200, 320]) {
    const started = performance.now();
    t.mock.timers.tick(lookupMs);
    let played = false;
    const turn = Promise.resolve(waitForTurnTime(started,quickMoveMs,signal)).then(ready => { played = ready; });
    if (lookupMs < 200) {
      t.mock.timers.tick(199 - lookupMs);
      await Promise.resolve();
      assert.equal(played, false);
      t.mock.timers.tick(1);
    }
    await turn;
    assert.equal(played, true);
    assert.equal(performance.now() - started, Math.max(200,lookupMs));
  }
});

test('leaving the position cancels a pending quick move immediately', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const controller = new AbortController();
  const wait = waitForTurnTime(performance.now(),quickMoveMs,controller.signal);
  t.mock.timers.tick(80);
  controller.abort();
  assert.equal(await wait,false);
  assert.equal(await waitForTurnTime(performance.now(),quickMoveMs,controller.signal),false);
});

test('fresh and restored human games keep the chosen search budget for either color', () => {
  assert.deepEqual(moveTimePresets,[1000,5000,60000]);
  assert.equal(levelMoveTimesMs[defaultAILevel],1000);
  assert.equal(newGameMoveTime({},defaultAILevel).moveTimeMs,1000);
  assert.equal(newGameMoveTime({level:2,moveTimeMs:5000},0).moveTimeMs,levelMoveTimesMs[0]);
  for (const human of ['red','black']) {
    const {record,settings} = mateFixture(human);
    for (const moveTimeMs of [...moveTimePresets,350,2750]) {
      const session = {body:JSON.stringify(record),settings:{...settings,moveTimeMs,level:2},id:'saved'};
      const saved = restoreGameSession(session,{moveTimeMs:1000}).settings;
      assert.equal(effectiveMoveTimeMs(saved),moveTimeMs);
      assert.equal(newGameMoveTime(saved,2).moveTimeMs,moveTimeMs);
      assert.equal(effectiveMoveTimeMs({...saved,[human]:'ai'}),moveTimeMs);
    }
  }
});

test('preset and custom 5 seconds keep distinct choices through saved games and new games', () => {
  const {record,settings} = mateFixture('red');
  const five = editMoveTime({moveTimeMs:5000});
  for (const choice of [5000, 'custom']) {
    const selection = selectedMoveTime({...five, choice});
    assert.equal(selection.moveTimeMs,5000);
    const session = {body:JSON.stringify(record),settings:{...settings,...selection,level:2},id:'5s'};
    const saved = restoreGameSession(session,{}).settings;
    assert.equal(editMoveTime(saved).choice,choice);
    assert.equal(editMoveTime(newGameMoveTime(saved,2)).choice,choice);
  }
  const legacy = {body:JSON.stringify(record),settings:{...settings, moveTimeMs:5000},id:'legacy'};
  assert.equal(editMoveTime(restoreGameSession(legacy,{customMoveTime:true}).settings).choice,5000);
  assert.equal(editMoveTime({moveTimeMs:2500}).choice,'custom');
});

test('only a valid custom draft can be applied, while a preset ignores unfinished input', () => {
  for (const seconds of ['', '.', '0.04', '60.001', '1.2345', '1e1']) {
    assert.equal(selectedMoveTime({choice:'custom',seconds}),null);
    assert.equal(selectedMoveTime({choice:1000,seconds}).moveTimeMs,1000);
  }
  for (const [seconds, ms] of [['.05',50],['2,5',2500],['1.000',1000],['60',60000]]) {
    assert.deepEqual(selectedMoveTime({choice:'custom',seconds}),{moveTimeMs:ms,customMoveTime:true});
  }
});

test('search overrun counts exclude network, rendering and untimed fallback moves', () => {
  const sample={depth:6,moveBudgetMs:1000,totalMs:1300};
  const summary=sampleSummary([{...sample,timing:{searchMs:998}},{...sample,timing:{searchMs:1001}},sample]);
  assert.match(summary,/搜索超预算 1 次/);
  assert.match(summary,/整步 P50 1300 ms/);
});

test('review uses the displayed ply for check, checkmate, stalemate and draw notices', () => {
  const kings=[piece('king','red',3,9),piece('king','black',4,0)];
  const checked=[...kings,piece('rook','red',4,7)];
  const stalemate=[...kings,piece('rook','red',5,1)];
  const mate=[...stalemate,piece('rook','red',4,1)];
  for(const [pieces,notice] of [[checked,'将军'],[stalemate,'困毙'],[mate,'绝杀']]) {
    assert.equal(reviewCheckNotice({pieces,turn:'black',history:[]},0),notice);
    const step={pieces,turn:'black',before:encode(pieces)};
    assert.equal(reviewCheckNotice({pieces:kings,turn:'red',history:[step]},0),notice);
  }
  assert.equal(reviewCheckNotice({pieces:kings,turn:'black',history:[]},0),'和棋');
  for (const [pieces, notice] of [[stalemate,'困毙'],[mate,'绝杀']]) {
    assert.equal(reviewCheckNotice({pieces,turn:'black',history:[],recordResult:'1/2-1/2'},0),notice);
  }
});

test('the draw notice follows threefold repetition and disappears after undo', () => {
  const cycle = [['red',1,9,2,7],['black',1,0,2,2],['red',2,7,1,9],['black',2,2,1,0]];
  const record = {initialTurn:'red',turn:'red',moves:[...cycle,...cycle]};
  const {restored} = restoreGameRecord(record,{red:'human',black:'human'});
  assert.equal(reviewCheckNotice(restored,4),null);
  assert.equal(reviewCheckNotice(restored,8),'和棋');
  assert.equal(reviewCheckNotice(restored,7),null);
  const undone = undoGameMove(restored,true);
  assert.equal(reviewCheckNotice(undone,undone.history.length),null);
  const continued = restoreGameRecord({...record,turn:'black',moves:[...record.moves,['red',0,6,0,5]]}, {}, 'replay');
  assert.equal(reviewCheckNotice(continued.restored,8),null);
  assert.equal(reviewCheckNotice({...restored,recordResult:'1-0'},8),null);
});

test('a draw agreed in an imported record is only announced at the last ply', () => {
  const moves = [['red',1,9,2,7],['black',1,0,2,2]];
  const {restored} = restoreGameRecord({initialTurn:'red',turn:'red',moves,result:'1/2-1/2'}, {}, 'replay');
  assert.equal(reviewCheckNotice(restored,0),null);
  assert.equal(reviewCheckNotice(restored,1),null);
  assert.equal(reviewCheckNotice(restored,2),'和棋');
  assert.equal(reviewCheckNotice({...restored,recordResult:'*'},2),null);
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

test('reviewing a long-check sequence uses only history up to the displayed position', async () => {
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
  const record = {pieces,turn,history,settings:{}};
  const original = structuredClone(record);
  for (const cursor of [0,4]) {
    assert.deepEqual(studyBoardInput(record,cursor,point(4,3)).press(point(3,3)).move, ['red',4,3,3,3]);
  }
  assert.equal(studyBoardInput(record,8,point(4,3)).press(point(3,3)).error,'长将须变着');
  const board = encode(pieces);
  assert.equal(ponderChildInput(record,{from:point(4,3),to:point(3,3)},board.slice().reverse(),
    repetitionBans(history,pieces,board,turn)),null);
  const {signal} = new AbortController();
  setSearch(async input => {
    assert.deepEqual(input.banned,[...repetitionBans(history,pieces,board,turn).keys()]);
    return searched(4,3,3,3);
  });
  await assert.rejects(analyzeReviewPosition(record,8,'deep',signal),/合法着法/);
  setSearch(async () => searched(4,3,4,4));
  const best = await analyzeReviewPosition(record,8,'deep',signal);
  assert.ok(studyBoardInput(record,8,best.move.from).press(best.move.to).move);
  assert.deepEqual(record,original);
});

test('pondering the potential reply builds the actual child board, hashes and reversible clock', () => {
  const settings = {red:'human',black:'ai',soundEffects:false};
  const record = {format:'xiangqi-record',version:1,turn:'red',moves:[]};
  const parent = restoreGameRecord(record,settings).restored;
  const rules = encode(parent.pieces).reverse();
  for (const to of [point(4,7),point(7,0)]) { // A quiet cannon move and a cannon capture.
    const child = ponderChildInput(parent,{from:point(7,7),to},rules,new Map());
    const played = restoreGameRecord({...record,turn:'black',moves:[['red',7,7,to.col,to.row]]},settings).restored;
    const board = encode(played.pieces);
    assert.deepEqual(child,{board,red:false,ply:1,history:played.history.map(step=>step.hash),
      banned:[...repetitionBans(played.history,played.pieces,board,'black').keys()],
      reversible:reversibleHistory(board,'black',played.history)});
  }
  const pieces = [...kings,piece('rook','red',1,1),piece('rook','red',4,1)];
  const root = {pieces,turn:'red',history:[]};
  assert.equal(ponderChildInput(root,{from:point(1,1),to:point(3,1)},encode(pieces).reverse(),new Map()),null);
  assert.equal(parent.history.length,0);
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

const testConfig = {A:{engine:'cpp',threads:3,timeMs:70},B:{engine:'cpp',threads:4,timeMs:80},
  judge:{engine:'cpp',threads:1,timeMs:90},games:2,maxPlies:2,alternate:true};

test('arena monitor keeps scheduled games separate from started boards and preserves seat order',()=>{
  const config={...testConfig,games:100};
  const {games}=startArena(config);
  const slots=arenaSlots(config,games);
  assert.equal(slots.length,100);
  assert.equal(slots[0].game,games[0]);
  assert.equal(slots[0].group,'current');
  assert.ok(slots.slice(1).every(s=>s.group==='waiting' && !s.game));
  assert.equal(slots[99].red,'B');
  assert.equal(slots[99].black,'A');
  assert.equal(games.length,1);
  assert.ok(arenaSlots({...config,alternate:false}).every(s=>s.red==='A' && s.black==='B'));
  for (const count of [NaN,0,1.5,101]) assert.deepEqual(arenaSlots({...config,games:count}),[]);
});

test('arena separates player and judge searches, swaps seats and exports replayable games', async()=>{
  const calls=[];
  setSearch(async input=>{
    const {role,gameId,threads}=input.arena;
    calls.push([role,gameId,threads,input.timeMs,input.ply]);
    assert.equal(input.gameplaySearch,true);
    assert.equal(input.book,false);
    assert.equal(input.history.length,input.ply);
    const result = input.ply===0 ? searched(7,7,4,7) : input.ply===1 ? searched(7,0,6,2) : searched(7,9,6,7);
    result.timing.workers=threads;
    return result;
  });
  let batch=startArena(testConfig);
  const signal=new AbortController().signal;
  for(let step=0;step<10;step++) {
    batch=await stepArena(batch,signal);
    if(step===4) assert.deepEqual(arenaSlots(testConfig,batch.games).map(s=>s.group),['finished','current']);
  }
  assert.ok(arenaSlots(testConfig,batch.games).every(s=>s.group==='finished'));
  assert.equal(await stepArena(batch,signal),batch);
  assert.deepEqual(calls.map(c=>c[0]),['judge','A','judge','B','judge','judge','B','judge','A','judge']);
  assert.equal(new Set(calls.map(c=>c[1])).size,2);
  calls.forEach(([role,,threads,ms,ply],i)=>{
    assert.equal(threads,testConfig[role].threads);
    assert.equal(ms,testConfig[role].timeMs);
    assert.equal(ply,Math.floor((i%5)/2));
  });
  assert.deepEqual(standings(batch.games),{A:0,B:0,draws:2,completed:2});
  for(const game of batch.games) {
    for(const format of ['json','pgn']) {
      const record=parseRecordText(arenaRecord(game,format));
      assert.equal(record.result,'1/2-1/2');
      assert.match(record.annotations[2],/手上限/);
      assert.equal(record.pgnHeaders.Red[0],game.red);
      assert.equal(record.pgnHeaders.Black[0],game.black);
      assert.deepEqual(restoreGameRecord(record).restored.pieces,game.review.pieces);
    }
  }
  const report=JSON.parse(JSON.stringify(arenaReport(batch,'已完成')));
  assert.equal(report.grades.A.官招,2);
  assert.equal(report.grades.B.官招,2);
  assert.equal(report.games[1].searches[0].seat,'B');
  assert.equal(report.games[1].searches[0].workers,4);
  assert.equal(report.games[1].evaluation.positions[0].workers,1);
  assert.equal(report.games[1].evaluation.positions.length,3);
  assert.ok(report.games[1].evaluation.progress.complete);
  assert.match(arenaReportText(report),/第 2 局 · 红 B 对黑 A/);
});

test('arena checks rule wins before the ply limit and maps wins to the correct seat',async()=>{
  for(const human of ['red','black']) {
    const {record}=mateFixture(human);
    const batch=startArena(testConfig);
    const {restored}=restoreGameRecord({...record,result:'*'});
    batch.games[0].review=restored;
    batch.games[0].points=[{},{}];
    setSearch(()=>assert.fail('no search in terminal positions'));
    const next=await stepArena(batch,new AbortController().signal);
    assert.equal(next.games[0].review.recordResult,record.result);
    assert.match(next.games[0].reason,/绝杀/);
    const winner=human==='red'?'B':'A';
    assert.equal(standings(next.games)[winner],1);
    assert.equal(standings([{...next.games[0],red:'B',black:'A'}])[winner==='A'?'B':'A'],1);
  }
});

test('arena retries only the missing step and leaves stopped games unfinished',async()=>{
  const controller=new AbortController();
  let batch=startArena({...testConfig,alternate:false});
  setSearch(async ()=>searched(7,7,4,7));
  batch=await stepArena(batch,controller.signal);
  assert.equal(nextRole(batch.games[0]),'A');
  setSearch(async()=>{throw Error('服务掉线');});
  await assert.rejects(stepArena(batch,controller.signal),/掉线/);
  assert.equal(batch.games[0].searches.length,0);
  setSearch(async()=>searched(1,7,4,7));
  batch=await stepArena(batch,controller.signal);
  assert.equal(nextRole(batch.games[0]),'judge');
  assert.equal(batch.games[0].points.length,1);
  const report=arenaReport(batch,'已停止');
  assert.equal(report.standings.completed,0);
  assert.equal(report.games[0].result,'*');
  assert.equal(report.grades.A.未评级,1);
  setSearch(()=>new Promise(()=>{}));
  const pending=stepArena(batch,controller.signal);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  setSearch(async()=>searched(7,0,6,2));
  const next=await stepArena(batch,new AbortController().signal);
  assert.equal(next.games[0].review.history.length,1);
  assert.equal(next.games[0].points.length,2);
  assert.equal(nextRole(next.games[0]),'B');
});

test('arena rejects invalid limits, threads and times',()=>{
  assert.equal(configError(defaultArena),undefined);
  for (const patch of [{games:0},{games:1.5},{games:NaN},{maxPlies:0},{maxPlies:1001},
    {A:{...testConfig.A,threads:33}},{B:{...testConfig.B,engine:'js'}},{judge:{...testConfig.judge,timeMs:49}},
    {judge:{...testConfig.judge,timeMs:60001}},{A:{...testConfig.A,engine:'auto'}}]) {
    assert.throws(()=>startArena({...testConfig,...patch}));
  }
});
