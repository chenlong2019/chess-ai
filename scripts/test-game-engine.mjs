import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { INITIAL_RED_BOTTOM_BOARD } from '../src/xiangqi/engine/chess-ai.js';
import { moveKey } from '../src/xiangqi/engine/repetition.js';

const loader = registerHooks({ resolve(specifier, context, next) {
  return next(specifier === './ponder' ? './ponder.ts' : specifier, context);
} });
const { engineSettings, gameEngine, searchGameMove, searchLabel, tableResultText, swapEngines, usesOpeningBooks } =
  await import('../src/xiangqi/gameEngine.ts');
loader.deregister();

const duel = Object.freeze({red:'ai', black:'ai', redEngine:'js', blackEngine:'cpp'});
const input = Object.freeze({board:INITIAL_RED_BOTTOM_BOARD, red:true, timeMs:1000, gameplaySearch:true,
  cppThreads:2, book:true, cloudBook:'opening'});
const result = (path, fx=0) => ({best:{fx,fy:6,tx:fx,ty:5,depth:5,score:17},timing:{path,budget:1000}});
const local = async () => result('worker', 2);
const {signal} = new AbortController();

test('old preferences default each missing or unknown engine independently to automatic', () => {
  assert.deepEqual(engineSettings(), {redEngine:'auto', blackEngine:'auto'});
  assert.deepEqual(engineSettings({blackEngine:'cpp'}), {redEngine:'auto', blackEngine:'cpp'});
  assert.deepEqual(engineSettings({redEngine:'js',blackEngine:'invalid'}), {redEngine:'js',blackEngine:'auto'});
});

test('only automatic play forwards local ordering, with a separate label for solved local results',async()=>{
  const hint=moveKey(2,6,2,5);
  const position={...input,endgameHint:hint,tablebase:true};
  const check=expected=>async p=>{
    assert.equal(p.endgameHint,expected);
    assert.equal(p.tablebase,expected===undefined?undefined:true);
    return {...result('cpp',2),timing:{path:'cpp',endgameHint:expected}};
  };
  const answer=await searchGameMove('auto',position,signal,check(hint),local);
  assert.equal(searchLabel(answer.timing),'C++ · 残局库排序');
  assert.equal(searchLabel({path:'js',endgameHint:hint}),'JS · 残局库排序');
  assert.equal(searchLabel({path:'local',localOutcome:0}),'本地残局库');
  assert.equal(searchLabel({path:'cpp',tablebase:{outcome:1,distance:2}}),'本地精确残局表');
  assert.equal(searchLabel({path:'cpp',teacherHint:'0207'}),'C++ · 教师排序');
  assert.equal(tableResultText({outcome:1,distance:15}),'保胜 · 至吃子或终局 15 手');
  assert.equal(tableResultText({outcome:0,distance:null}),'守和');
  assert.equal(tableResultText({outcome:-1,distance:null}),'必败');
  for (const engine of ['js','cpp']) await searchGameMove(engine,position,signal,check(),check());
  assert.equal(position.endgameHint,hint);
  assert.equal(position.tablebase,true);
  await assert.rejects(searchGameMove('auto',{...position,blindTest:true},signal,check(),check()),/指定引擎/);
});

test('self-play follows the moving side, swapping changes only the two engines', () => {
  const swapped = {...duel, ...swapEngines(duel)};
  for (const side of ['red','black']) {
    assert.equal(gameEngine(duel, side), side === 'red' ? 'js' : 'cpp');
    assert.equal(gameEngine(swapped, side), side === 'red' ? 'cpp' : 'js');
    assert.equal(usesOpeningBooks(duel, side), false);
    assert.equal(usesOpeningBooks({...duel,blackEngine:'auto'}, side), false);
    assert.equal(usesOpeningBooks({...duel,...engineSettings()}, side), true);
    assert.equal(gameEngine({...duel,red:'human'}, side), 'cpp');
    assert.equal(gameEngine({...duel,black:'human'}, side), 'js');
    assert.equal(usesOpeningBooks({...duel,red:'human',blackEngine:'auto'},side), true);
  }
  assert.deepEqual(swapEngines(swapped), engineSettings(duel));
});

test('manual selections run only the specified engine without book or cloud shortcuts', async t => {
  const cpp = t.mock.fn(async () => result('cpp'));
  const js = t.mock.fn(local);
  assert.equal(searchLabel((await searchGameMove('js',input,signal,cpp,js)).timing),'JS');
  assert.equal(cpp.mock.callCount(),0);
  assert.equal(searchLabel((await searchGameMove('cpp',input,signal,cpp,js)).timing),'C++');
  for (const search of [cpp,js]) {
    assert.equal(search.mock.callCount(),1);
    assert.deepEqual(search.mock.calls[0].arguments[0],{...input,book:false,cloudBook:undefined});
  }
  await assert.rejects(searchGameMove('js',input,signal,cpp,async()=>{throw Error('local error');}), /local error/);
  assert.equal(cpp.mock.callCount(),1);
});

test('automatic tries C++ first and keeps a legal cloud or exact endgame result', async t => {
  const js = t.mock.fn(local);
  for (const [extra, label] of [[{},'C++'],[{book:'chessdb-opening'},'云库'],[{graph:{distance:null}},'C++']]) {
    const reply = result('cpp');
    reply.timing = {...reply.timing, ...extra};
    if (extra.graph || extra.book) reply.best.depth=0;
    const move = await searchGameMove('auto',input,signal,async position=>{
      assert.equal(position.cloudBook,'opening');
      return reply;
    },js);
    assert.equal(move,reply);
    assert.equal(searchLabel(move.timing),label);
  }
  assert.equal(js.mock.callCount(),0);
});

test('missing, failed, wrong-side, banned or otherwise invalid C++ results fall back only in automatic mode', async t => {
  const position = {...input,banned:[moveKey(0,6,0,5)]};
  const invalid = [null,async()=>{throw Error('offline');},async()=>result('cpp'),async()=>result('js',2),
    async()=>({...result('cpp'),best:null}),async()=>({...result('cpp'),best:{fx:0,fy:3,tx:0,ty:4}}),
    async()=>({...result('cpp'),best:{fx:2,fy:6,tx:2,ty:4}})];
  for (const cpp of invalid) {
    const js = t.mock.fn(local);
    await assert.rejects(searchGameMove('cpp',position,signal,cpp,js), /C\+\+|offline/);
    assert.equal(js.mock.callCount(),0);
    assert.deepEqual(await searchGameMove('auto',position,signal,cpp,js),result('worker',2));
    assert.equal(js.mock.callCount(),1);
    assert.deepEqual(js.mock.calls[0].arguments[0], {...position, cloudBook:undefined});
  }
});

test('timeout stops the C++ request, automatic starts a fresh JS search with the same budget', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const cpp = t.mock.fn(()=>new Promise(()=>{}));
  const js = t.mock.fn(local);
  for (const mode of ['cpp','auto']) {
    const turn = searchGameMove(mode,input,signal,cpp,js);
    const child = cpp.mock.calls.at(-1).arguments[1];
    t.mock.timers.tick(6999);
    assert.ok(!child.aborted);
    t.mock.timers.tick(1);
    assert.ok(child.aborted);
    if (mode === 'cpp') {
      await assert.rejects(turn,/C\+\+ 搜索超时/);
      assert.equal(js.mock.callCount(),0);
    } else {
      assert.deepEqual(await turn,result('worker',2));
      const [position,active] = js.mock.calls[0].arguments;
      assert.equal(position.timeMs,input.timeMs);
      assert.ok(!active.aborted);
    }
  }
});

test('leaving a position immediately cancels even an unresponsive engine without fallback', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const mode of ['cpp','js','auto']) {
    const controller = new AbortController();
    const search = t.mock.fn(()=>new Promise(()=>{}));
    const turn = searchGameMove(mode,input,controller.signal,search,search);
    controller.abort();
    await assert.rejects(turn,{name:'AbortError'});
    await assert.rejects(searchGameMove(mode,input,controller.signal,search,search),{name:'AbortError'});
    assert.ok(search.mock.calls[0].arguments[1].aborted);
    assert.equal(search.mock.callCount(),1);
  }
});
