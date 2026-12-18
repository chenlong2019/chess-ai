import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { INITIAL_RED_BOTTOM_BOARD, MATE_SCORE } from '../src/xiangqi/engine/chess-ai.js';
import { moveKey } from '../src/xiangqi/engine/repetition.js';

// Metro resolves extensionless modules; the tests run directly in Node.
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (['./core/cpp', './analysisJobs', './timedJsMove', './ponder', './pikafishReply'].includes(specifier)) specifier += '.ts';
    if (specifier === './engine/chess-ai') specifier += '.js';
    return next(specifier, context);
  },
});
const { requestCpp, requestPonder, requestAnalysis, requestPikafish, requestPikafishScore,
  requestPikafishQuickScan, requestPikafishCandidate } = await import('../src/xiangqi/analysisClient.web.ts');
const { searchGameMove } = await import('../src/xiangqi/gameEngine.ts');
const { compute } = await import('../src/xiangqi/analysisJobs.ts');
loader.deregister();

process.env.EXPO_PUBLIC_CHESS_CPP_URL = 'http://engine.test';
process.env.EXPO_PUBLIC_PIKAFISH_URL = 'http://pikafish.test';
const input = {board:[], red:true, timeMs:900};
const move = '0605';
const searchReply = {engine:'chess-cpp', move, depth:7, score:9, elapsedMs:690, threads:1};

const js = (position, signal) => requestAnalysis('move', position, undefined, signal);
const automatic = (position, signal) => searchGameMove('auto', position, signal, requestCpp, js);

test('Pikafish bans only expand root searches and preserve the independent score and candidate pools', async t => {
  const {signal} = new AbortController();
  const root = {board:INITIAL_RED_BOTTOM_BOARD,red:true,timeMs:300};
  const restricted = {...root,banned:[moveKey(0,6,0,5),moveKey(2,6,2,5)]};
  const calls = [];
  t.mock.method(globalThis,'fetch',async (_url,init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    // The native bridge only fills in individual line scores for MultiPV.
    return Response.json({move:'4645',score:0,depth:12,elapsedMs:300,threads:1,
      candidates:body.hints ? [{move:'4645',score:100000,matePlies:5,depth:12},
        {move:'0605',score:100000,matePlies:1,depth:12},{move:'2625',score:38,depth:11}] : undefined});
  });
  await requestPikafish(root,signal);
  const score = await requestPikafishScore(restricted,signal);
  assert.deepEqual(score,{score:MATE_SCORE-5,depth:12});
  await requestPikafishQuickScan(root,signal);
  await requestPikafishQuickScan(restricted,signal);
  await requestPikafishCandidate(restricted,'4645',signal);
  const [single,scoring,scan,restrictedScan,child] = calls;
  assert.equal(single.hints,undefined);
  assert.equal(scoring.pool,'score');
  assert.equal(scoring.multiPv,3);
  assert.equal(restrictedScan.pool,'analysis');
  assert.equal(restrictedScan.multiPv,scan.multiPv);
  assert.equal(child.pool,'analysis');
  assert.deepEqual(child.moves,['4645']);
  assert.equal(child.hints,undefined);
});

test('web blind tests reject older or assisted services and only label confirmed ordering hints',async t=>{
  let extra={};
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    calls.push(JSON.parse(init.body));
    return Response.json({...searchReply,...extra});
  });
  const run=options=>requestCpp({...input,gameplaySearch:true,...options},new AbortController().signal);
  for (extra of [{},{blindTest:true,graph:{}},{blindTest:true,book:'chessdb-endgame'},{blindTest:true,endgameHint:11}]) {
    await assert.rejects(run({blindTest:true}),/不支持无库测试/);
  }
  extra={blindTest:true};
  assert.equal((await run({blindTest:true})).timing.path,'cpp');
  assert.ok(calls.every(c=>c.blindTest && !c.book && c.cloudBook===undefined && c.endgameHint===undefined));
  extra={};
  assert.equal((await run({endgameHint:27})).timing.endgameHint,undefined);
  extra={endgameHint:27};
  assert.equal((await run({endgameHint:27})).timing.endgameHint,27);
  assert.equal(calls.at(-1).endgameHint,27);
});

test('human matches send the selected 1s, 5s or 60s directly and accept delayed delivery', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:100});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const {timeMs, gameplaySearch} = JSON.parse(init.body);
    calls.push([url, timeMs, gameplaySearch]);
    t.mock.timers.tick(timeMs + 380);
    assert.ok(!init.signal.aborted);
    return Response.json({...searchReply, elapsedMs:timeMs});
  });
  const budgets = [1000,5000,60000];
  for (const timeMs of budgets) {
    const result = await requestCpp({...input, timeMs, gameplaySearch:true}, new AbortController().signal);
    assert.equal(result.timing.budget,timeMs);
    assert.equal(result.timing.searchMs,timeMs);
  }
  assert.deepEqual(calls,budgets.map(ms=>['http://engine.test/api/search', ms, true]));
});

test('an unavailable service and worker startup leave the human search budget intact', async t => {
  t.mock.timers.enable({apis:['Date'], now:100});
  t.mock.method(globalThis, 'fetch', async () => {
    t.mock.timers.tick(800);
    throw new TypeError('service unreachable');
  });
  const savedWorker = globalThis.Worker;
  const savedWindow = globalThis.window;
  t.after(() => {
    if (savedWorker === undefined) delete globalThis.Worker; else globalThis.Worker = savedWorker;
    if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow;
  });
  globalThis.window = {location:{href:'http://game.test'}};
  globalThis.Worker = class {
    postMessage({kind, input}) {
      t.mock.timers.tick(400);
      const result = compute(kind,input,true);
      queueMicrotask(() => this.onmessage({data:{result}}));
    }
    terminate() {}
  };
  const board = Array.from({length:10}, () => Array(9).fill(0));
  board[9][4] = 5;
  board[0][3] = 12;
  const result = await automatic({board,red:true,timeMs:5000,gameplaySearch:true},new AbortController().signal);
  assert.equal(result.timing.path,'worker');
  assert.equal(result.timing.budget,5000);
});

test('a caller with an explicit wall-clock deadline posts only its remaining time', async t => {
  t.mock.timers.enable({apis:['Date'], now:100});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, JSON.parse(init.body).timeMs]);
    return Response.json(searchReply);
  });
  const result = await requestCpp({...input, moveDeadline:800}, new AbortController().signal);
  assert.deepEqual(calls, [['http://engine.test/api/search',700]]);
  assert.equal(result.timing.budget,700);
  assert.equal(result.timing.searchMs,690);
});

test('a stalled service is aborted at the deadline and starts no extra search', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:100});
  let requestSignal;
  const fetch = t.mock.method(globalThis, 'fetch', (url, init) => new Promise((_, reject) => {
    requestSignal = init.signal;
    requestSignal.addEventListener('abort', () => reject(requestSignal.reason), {once:true});
  }));
  const result = automatic({...input, moveDeadline:800}, new AbortController().signal);
  t.mock.timers.tick(699);
  assert.equal(requestSignal.aborted,false);
  t.mock.timers.tick(1);
  assert.equal(requestSignal.aborted,true);
  assert.equal(fetch.mock.callCount(),1);
  const fallback = await result;
  assert.equal(fallback.best,null);
  assert.equal(fallback.timing.budget,0);
});

test('less than 50 ms remaining avoids the HTTP request and worker startup', async t => {
  t.mock.timers.enable({apis:['Date'], now:999});
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('late POST'));
  const result = await automatic({...input, moveDeadline:1000},new AbortController().signal);
  assert.equal(fetch.mock.callCount(),0);
  assert.equal(result.best,null);
  assert.equal(result.timing.path,'sync');
});

test('a network error near the deadline leaves the JS fallback its original 40 ms', async t => {
  t.mock.timers.enable({apis:['Date'], now:100});
  t.mock.method(globalThis, 'fetch', async () => {
    t.mock.timers.tick(160);
    throw new TypeError('network disconnected');
  });
  const result = await automatic({...input, moveDeadline:300},new AbortController().signal);
  assert.equal(result.best,null);
  assert.equal(result.timing.budget,40);
});

test('long moves and background pondering still check the service capability', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(new URL(url).pathname);
    return Response.json(url.endsWith('/health') ? {engine:'chess-cpp'} : searchReply);
  });
  const {signal} = new AbortController();
  await requestCpp({...input, moveDeadline:Date.now()+5000, timeMs:5000},signal);
  await requestPonder(input,signal);
  assert.deepEqual(calls,['/health','/api/search','/health','/api/search']);
});

test('cancelling a live fast search propagates to the service and caller', async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', (_, {signal}) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {once:true});
  }));
  const result = automatic({...input, moveDeadline:Date.now()+1000},controller.signal);
  controller.abort();
  await assert.rejects(result,{name:'AbortError'});
});

test('a forced C++ turn never starts the browser JS fallback when the service fails', async t => {
  const fetch = t.mock.method(globalThis,'fetch',async () => { throw new TypeError('offline'); });
  const local = t.mock.fn(js);
  await assert.rejects(searchGameMove('cpp', {...input,gameplaySearch:true}, new AbortController().signal,
    requestCpp, local), /无法连接 C\+\+/);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(local.mock.callCount(),0);
});
