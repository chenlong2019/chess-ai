import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { searchExperiments } from './cpp-search-quality.mjs';
import { clock, horse } from './fixtures/tablebase-history.mjs';
import { afterMove } from '../src/xiangqi/endgame/library.ts';

const exe = process.env.CHESS_CPP_EXE || fileURLToPath(new URL(
  '../modules/xiangqi-engine/build/release/chess-cpp' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
const cli = fileURLToPath(new URL('./serve-chess-cpp.mjs', import.meta.url));
const board = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321'
  .split('/').map(rank => [...rank].map(piece => parseInt(piece,16)));
const endgameOrigin = '00000c000/000000008/000000000/000000000/000000000/000000000/700000000/000000000/100000000/000050000';
const endgameBoard = endgameOrigin.split('/').map(rank => Array.from(rank, piece => parseInt(piece,16)));

async function until(check) {
  for (let i=0; i<150; i++) {
    const value = await check();
    if (value) return value;
    await delay(20);
  }
  throw Error('Timed out waiting for the isolated search service');
}

async function startService(t, {nodeArgs=[], transport, onLine, executable=exe, quality='', tableDir}={}) {
  const env = {...process.env, CHESS_CPP_EXE:executable, CHESS_CPP_HOST:'127.0.0.1', CHESS_CPP_PORT:'0',
    CHESS_CPP_NNUE:'', CHESS_CPP_WEIGHTS:'', CHESS_CPP_SEARCH_QUALITY:quality};
  if (transport === undefined) delete env.CHESS_CPP_CHESSDB;
  else env.CHESS_CPP_CHESSDB = transport;
  if (tableDir) env.CHESS_TABLEBASE_DIR=env.CHESS_GUARD_TABLEBASE_DIR=tableDir;
  const child = spawn(process.execPath, [...nodeArgs, cli], {windowsHide:true, stdio:['ignore','pipe','pipe'], env});
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  let address, stderr = '';
  const pids = [];
  child.stderr.on('data', chunk => { stderr += chunk; });
  createInterface({input:child.stdout}).on('line', line => {
    onLine?.(line);
    const url = /chess-cpp HTTP (http:\/\/\S+)/.exec(line);
    if (url) address = url[1];
    const pid = /search worker started pid=(\d+)/.exec(line);
    if (pid) pids.push(Number(pid[1]));
  });
  await until(() => {
    if (child.exitCode !== null) throw Error(stderr || 'Search service exited');
    return address;
  });
  const health = async () => (await fetch(address+'/health')).json();
  const search = (timeMs, options={}, signal) => fetch(address+'/api/search', {method:'POST',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({board, turn:'red', threads:1, timeMs, ...options}), signal});
  return {health, search, pids};
}

const tableExe=join(dirname(exe),'chess-tablebase'+(process.platform==='win32'?'.exe':''));
test('a certified hit bypasses search, a teacher candidate only orders, and the exact history is required',{
  skip:!existsSync(tableExe) && 'Build chess-tablebase to test the local table service',
},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'xq-table-test-'));
  const five='0000c0000/0000b0000/000000000/000070000/000000000/000000000/000000000/000000000/000040000/000050000';
  const hard='0008c0000/000000000/100000000/000000000/000000000/000000000/000000000/000400000/000500000/000000000';
  const config={version:1,teacherSha256:'1'.repeat(64),budgets:[262144,1048576]};
  const hints={[`${hard} 0 ${hard} 0 -`]:'0242',[`${five} 0 ${five} 0 -`]:'4847'};
  const position=text=>({board:text.split('/').map(r=>Array.from(r,p=>parseInt(p,16))),
    turn:'red',tablebase:true,book:false,reversible:{origin:text,first:'red',moves:[]}});
  execFileSync(tableExe,['build',dir,'KK','A-','H-','P-','H-A','A-P','AP-','A-A','AP-A','AA-','HAA-','AA-A','HAA-A'],{windowsHide:true});
  writeFileSync(join(dir,'teacher-hints.json'),JSON.stringify({config,hints}));
  const {search,health,pids}=await startService(t,{transport:'off',tableDir:dir});
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  assert.equal((await health()).tablebase,true);
  assert.equal((await health()).teacherHints,2);
  const hit=await (await search(1000,position(five))).json();
  assert.equal(hit.move,'4342');
  assert.deepEqual(hit.tablebase,{outcome:1,distance:19});
  assert.deepEqual([hit.score,hit.threads,hit.nodes,hit.depth,hit.teacherHint],[null,0,0,0,undefined]);
  const guarded=horse.slice(0,-19)+'000040000/000504000';
  const extended=await (await search(1000,position(guarded))).json();
  assert.deepEqual(extended.tablebase,{outcome:1,distance:27});
  assert.deepEqual([extended.move,extended.nodes,extended.depth,extended.teacherHint],['7756',0,0,undefined]);
  const moves=clock.match(/.{4}/g);
  const late=position(moves.reduce(afterMove,horse));
  const fresh=await (await search(1000,late)).json();
  assert.deepEqual(fresh.tablebase,{outcome:1,distance:17});
  const checked=await (await search(1000,{...late,quietPlies:59,reversible:{origin:horse,first:'black',moves}})).json();
  assert.deepEqual(checked.tablebase,{outcome:0,distance:null,proofNodes:checked.nodes});
  assert.ok(checked.nodes>0 && checked.nodes<=2048);
  assert.deepEqual([checked.score,checked.threads,checked.depth,checked.teacherHint],[null,1,0,undefined]);
  assert.equal(pids.length,0);
  const ordinary=await (await search(150,position(hard))).json();
  assert.equal(ordinary.teacherHint,'0242');
  assert.ok(ordinary.nodes>0 && ordinary.depth>0 && Number.isFinite(ordinary.score));
  assert.equal(ordinary.tablebase,undefined);
  assert.equal(ordinary.endgameHint,undefined);
  const earlier=hard.replace('0008c0000','0080c0000');
  const changed=await (await search(150,{...position(hard),reversible:{origin:earlier,first:'black',moves:['2030']}})).json();
  assert.equal(changed.teacherHint,undefined);
  assert.ok(changed.nodes>0);
  for (const opt of [{tablebase:false},{banned:[18*90+22]},{endgameHint:18*90+22}]) {
    const reply=await (await search(100,{...position(hard),...opt})).json();
    assert.ok(reply.nodes>0);
    assert.equal(reply.teacherHint,undefined);
    if (opt.banned) assert.notEqual(reply.move,'0242');
  }
  for (const opt of [{blindTest:true},{hintDepth:3}]) {
    assert.equal((await search(100,{...position(five),...opt})).status,400);
  }
  assert.equal((await search(100,{...position(five),reversible:{origin:hard,first:'red',moves:[]}})).status,400);
});

test('HTTP searches reuse workers, enforce capacity, and recover after cancellation and failure', {
  skip: !existsSync(exe) && 'Build chess-cpp to test its HTTP service',
}, async t => {
  const {health, search, pids} = await startService(t);
  assert.deepEqual((await health()).searchQuality, []);
  for (let i=0; i<2; i++) {
    const response = await search(100);
    assert.equal(response.status, 200);
    assert.match((await response.json()).move, /^[0-8][0-9][0-8][0-9]$/);
  }
  assert.equal(pids.length, 1);
  // This passes HTTP input validation, then fails the engine's history replay.
  const badHistory = {origin:board.map(row=>row.map(n=>n.toString(16)).join('')).join('/'), first:'red', moves:['0000']};
  assert.equal((await search(100, {reversible:badHistory})).status, 400);
  const capacity = Math.min(2, (await health()).pool);
  const abort = new AbortController();
  const searches = [search(5000, {}, abort.signal).catch(err => err.name)];
  await until(async () => (await health()).active === 1);
  if (capacity > 1) searches.push(search(5000));
  await until(async () => (await health()).active === capacity && pids.length === capacity);
  assert.equal((await search(100)).status, 429);
  abort.abort();
  assert.equal(await searches[0], 'AbortError');
  if (capacity > 1) {
    process.kill(pids[1]);
    assert.equal((await searches[1]).status, 503);
  }
  await until(async () => (await health()).active === 0);
  const result = await search(100);
  assert.equal(result.status, 200);
  assert.equal(pids.length, capacity+1);
  assert.equal((await health()).allocated, 0);
});

// Installed only in the isolated service child. All outbound requests end here.
function mockChessDb(transport = 'https') {
  globalThis.fetch = async (url, {signal}) => {
    const query = new URL(url);
    console.log('stub lookup ' + query.search);
    if (query.origin !== transport + '://www.chessdb.cn' || query.pathname !== '/chessdb.php')
      throw Error('Unexpected lookup ' + query);
    if (query.searchParams.get('board').endsWith(' b')) {
      // Simulate one stalled network lookup. The service sets the time limit.
      return new Promise((_, reject) => {
        signal.throwIfAborted();
        signal.addEventListener('abort', () => reject(signal.reason), {once:true});
      });
    }
    return new Response(query.searchParams.has('endgame') ? 'egtb:a1a2' : 'move:c3c4');
  };
}

test('HTTP cloud hits are checked with local rules on every request and safely fall back', {
  skip: !existsSync(exe) && 'Build chess-cpp to test its HTTP service',
}, async t => {
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + mockChessDb.toString() + ')()');
  const lookups = [];
  const {health, search} = await startService(t, {nodeArgs:['--import', preload], transport:'https',
    onLine(line) {
      if (line.startsWith('stub lookup ')) lookups.push(new URLSearchParams(line.slice('stub lookup '.length)));
    }});
  assert.equal((await health()).chessdb, 'https', 'The engine must implement bookcheck');

  async function request(options, timeMs=100) {
    const response = await search(timeMs, options);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  }
  function checkHit(data, book, move) {
    assert.equal(data.engine, 'chess-cpp');
    assert.equal(data.book, book);
    assert.equal(data.move, move);
    assert.equal(data.score, null);
    assert.equal(data.depth, 0);
    assert.equal(data.nodes, 0);
    assert.equal(data.threads, 0);
    assert.equal(data.graph, undefined);
    assert.ok(Number.isFinite(data.elapsedMs) && data.elapsedMs >= 0);
  }
  function checkSearch(data) {
    assert.equal(data.book, undefined);
    assert.ok(Number.isFinite(data.score) && data.nodes > 0 && data.threads >= 1);
    assert.match(data.move, /^[0-8][0-9][0-8][0-9]$/);
  }

  const opening = {ply:0, book:true};
  const endgame = {board:endgameBoard, ply:80, book:true};
  checkHit(await request(opening, 5000), 'chessdb-opening', '2625');
  checkHit(await request(endgame, 5000), 'chessdb-endgame', '0807');
  assert.equal(lookups.length, 2);

  // Identical layout with different history. A cache hit must still run bookcheck.
  const reversible = {origin:endgameOrigin, first:'red', moves:['0807','8182','0708','8281','0807','8182','0708','8281']};
  const drawn = await request({...endgame, reversible}, 2000);
  assert.equal(drawn.book, undefined);
  assert.equal(drawn.move, null);
  assert.equal(drawn.score, 0);
  const malformed = await search(2000, {...endgame, reversible:{...reversible, moves:['0000']}});
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /illegal history move/);
  assert.equal(lookups.length, 2);

  for (const options of [{...opening, book:false}, {...endgame, book:false}, {...opening, ply:15},
    {...opening, cloudBook:'endgame'}, {...endgame, cloudBook:'opening'}])
    checkSearch(await request(options));
  assert.equal(lookups.length, 2);

  const ban = (2 + 9*6)*90 + (2 + 9*5); // c3c4
  const restricted = await request({...opening, banned:[ban]}, 1000);
  checkSearch(restricted);
  assert.notEqual(restricted.move, '2625');
  assert.equal(lookups.length, 3);
  assert.equal(lookups.at(-1).get('ban'), 'move:c3c4');

  const start = performance.now();
  const afterLookup = await request({...opening, turn:'black', gameplaySearch:true}, 500);
  const totalMs = performance.now() - start;
  checkSearch(afterLookup);
  // The timed-out book query takes ~100 ms outside the 500 ms search.
  assert.ok(afterLookup.elapsedMs >= 480, 'The engine should receive its full search time');
  assert.ok(totalMs - afterLookup.elapsedMs >= 75, 'Book lookup should be outside reported search time');
  assert.equal(lookups.length, 4);
  checkSearch(await request({...opening, turn:'black'}, 500)); // backoff skips network
  assert.equal(lookups.length, 4);
});

test('web cloud-book selection is opt-in per phase and respects a server-wide opt-out', {
  skip: !existsSync(exe) && 'Build chess-cpp to test its HTTP service',
}, async t => {
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + mockChessDb.toString() + ')("http")');
  const opening = {ply:0, cloudBook:'opening'};
  const endgame = {board:endgameBoard, ply:80, cloudBook:'endgame'};
  for (const transport of [undefined, 'off']) {
    let lookups = 0;
    const {health, search} = await startService(t, {transport, nodeArgs:['--import', preload],
      onLine(line) { if (line.startsWith('stub lookup ')) lookups++; }});
    assert.equal((await health()).chessdb, transport ?? 'http');
    for (const options of [{ply:0}, {ply:0, book:true}, {...opening, book:false}, {...endgame, book:false},
      {...opening, cloudBook:'endgame'}, {...endgame, cloudBook:'opening'}, {...opening, hintDepth:2}]) {
      const response = await search(100, options);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.book, undefined);
      assert.ok(Number.isFinite(result.score));
    }
    for (const cloudBook of [null, true, {}, 'both']) assert.equal((await search(100, {cloudBook})).status, 400);
    assert.equal((await search(100, {gameplaySearch:'true'})).status, 400);
    assert.equal(lookups, 0);
    for (const [options, move] of [[opening, '2625'], [endgame, '0807']]) {
      const response = await search(transport === 'off' ? 100 : 5000, options);
      assert.equal(response.status, 200);
      const result = await response.json();
      if (transport === 'off') {
        assert.equal(result.book, undefined);
      } else {
        assert.equal(result.book, 'chessdb-' + options.cloudBook);
        assert.equal(result.move, move);
      }
    }
    assert.equal(lookups, transport === 'off' ? 0 : 2);
  }
});

test('fixed-depth hints finish their requested iteration, honor proofs, and release their worker on abort', {
  skip: !existsSync(exe) && 'Build chess-cpp to test its HTTP service',
}, async t => {
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + mockChessDb.toString() + ')()');
  let lookups = 0;
  const {health, search, pids} = await startService(t, {transport:'https', nodeArgs:['--import',preload],
    onLine(line) { if (line.startsWith('stub lookup ')) lookups++; }});
  assert.equal((await health()).hintMaxDepth, 64);
  for (const bad of [0, 65, '4', null, 1.5]) assert.equal((await search(50, {hintDepth:bad})).status, 400);
  const request = async (hintDepth, options) => {
    const response = await search(undefined, {hintDepth, ply:0, book:true, ...options});
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.equal(data.hintDepth, hintDepth);
    assert.equal(data.book, undefined);
    return data;
  };
  const initial = await request(5);
  assert.equal(initial.depth, 5);
  assert.equal(initial.proven, false);
  const [fx,fy,tx,ty] = [...initial.move].map(Number);
  const restricted = await request(4, {banned:[(fy*9+fx)*90+ty*9+tx]});
  assert.notEqual(restricted.move, initial.move);
  assert.equal(restricted.depth, 4);

  const mateBoard = '000bcba00/000000000/0090a0009/00e0e0e0e/000200000/007000707/000070000/000000008/000086000/600005000';
  const mate = await request(64, {board:mateBoard.split('/').map(r => Array.from(r,p => parseInt(p,16))), turn:'black'});
  // engine_tests.cpp verifies both five-ply rook wins exhaustively. 8747 takes seven plies.
  assert.ok(['8727','8717'].includes(mate.move), mate.move);
  assert.equal(mate.score, 998999 - 5);
  assert.ok(mate.proven && mate.depth < 64);
  const draw = await request(64, {quietPlies:60});
  assert.equal(draw.move, null);
  assert.equal(draw.depth, 0);
  assert.equal(draw.proven, true);
  assert.equal(lookups, 0);

  const abort = new AbortController();
  const pending = search(50, {hintDepth:64}, abort.signal).catch(err => err.name);
  await until(async () => (await health()).active === 1);
  await delay(2200); // Exceeds the timed search worker watchdog, even with its 2 s grace.
  assert.equal((await health()).active, 1);
  abort.abort();
  assert.equal(await pending, 'AbortError');
  await until(async () => (await health()).allocated === 0);
  const timed = await (await search(100)).json();
  assert.equal(timed.hintDepth, undefined);
  assert.equal(timed.proven, undefined);
  assert.ok(timed.move && timed.depth > 0);
  assert.equal(pids.length, 2);
});

test('an executable without fixed-depth support cannot receive a depth hint', async t => {
  const {health, search, pids} = await startService(t, {executable:process.execPath});
  assert.equal((await health()).hintMaxDepth, 0);
  assert.equal((await search(undefined, {hintDepth:3})).status, 503);
  const unsupported = await search(200,{blindTest:true});
  assert.match((await unsupported.json()).error,/重新构建/);
  assert.equal(pids.length, 0);
});

const horseVsElephant='000000000/000000000/0000c0000/000000000/000000a00/000000000/000000000/000002000/000500000/000000000';
test('the C++ endgame hint orders only legal candidates and cannot force a worse move',{
  skip:!existsSync(exe) && 'Build chess-cpp to test local endgame ordering',
},()=>{
  const inspect=(threads,...args)=>JSON.parse(execFileSync(exe,['search',horseVsElephant,'red','4','0',String(threads),
    '--fixed-depth','--no-root-graph','--no-exchange-probe','--diagnostics','deep',...args],{
      env:{...process.env,CHESS_CPP_STABLE_ROOT:'1'},encoding:'utf8',windowsHide:true,timeout:10000,
    }));
  const first=p=>p.workers.flatMap(w=>w.roots).filter(r=>r.depth===1).sort((a,b)=>a.rank-b.rank).map(r=>r.move);
  const normal=inspect(1);
  const invalid=inspect(1,'--endgame-hint','0000');
  assert.deepEqual(first(invalid),first(normal));
  for (const threads of [1,2,4]) {
    const suggested=inspect(threads,'--endgame-hint','5736');
    assert.equal(first(suggested)[0],'5736');
    assert.deepEqual(new Set(first(suggested)),new Set(first(normal)));
    assert.notEqual(suggested.result.bestMove,'5736');
    const banned=inspect(threads,'--endgame-hint','5736','--ban','5736');
    assert.ok(!first(banned).includes('5736'));
  }
});

test('blind HTTP tests bypass cached graphs, books and exchange probes in one worker',{
  skip:!existsSync(exe) && 'Build chess-cpp to exercise blind search',
},async t=>{
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + mockChessDb.toString() + ')()');
  const lookups=[];
  const {search} = await startService(t,{nodeArgs:['--import',preload],transport:'https',
    onLine:line=>{if(line.startsWith('stub lookup '))lookups.push(line);}});
  const tiny={board:horseVsElephant.split('/').map(r=>[...r].map(c=>parseInt(c,16))),book:false};
  const hit=await (await search(2000,{...tiny,endgameHint:6168})).json();
  assert.ok(hit.graph && !hit.depth && !hit.nodes && hit.endgameHint===undefined);
  for (const input of [tiny,{board:endgameBoard,ply:80},{board,ply:0}]) {
    const answer=await (await search(150,{...input,blindTest:true,threads:4,gameplaySearch:true})).json();
    assert.equal(answer.blindTest,true,JSON.stringify(answer));
    assert.equal(answer.threads,1);
    assert.ok(!answer.graph && !answer.book && answer.endgameHint===undefined && answer.nodes>0 && answer.depth>0);
  }
  assert.deepEqual(lookups,[]);
  for (const extra of [{book:true},{cloudBook:'endgame'},{endgameHint:0},{hintDepth:5}]) {
    assert.equal((await search(100,{...extra,blindTest:true})).status,400);
  }
  for (const endgameHint of [-1,8100,'5745',0.5]) assert.equal((await search(100,{endgameHint})).status,400);
  const key=(6*9)*90+5*9;
  const position={board,book:false,endgameHint:key};
  assert.equal((await (await search(100,position)).json()).endgameHint,key);
  const banned=await (await search(100,{...position,banned:[key]})).json();
  assert.equal(banned.endgameHint,undefined);
  assert.notEqual(banned.move,'0605');
});

test('server search experiments accept only the three explicit opt-ins', () => {
  for (const value of [undefined, '', 'off']) assert.deepEqual(searchExperiments(value), []);
  assert.deepEqual(searchExperiments('cycleSearch, threatOrdering,cycleSearch'), ['cycleSearch','threatOrdering']);
  for (const value of ['all,off','cycleSearch,','__proto__','--tt','adaptiveVerification','typo'])
    assert.throws(() => searchExperiments(value), /CHESS_CPP_SEARCH_QUALITY/);
});

test('HTTP optional search profile matches a fresh CLI search with the same checking history', {
  skip: !existsSync(exe) && 'Build chess-cpp to test its HTTP service',
}, async t => {
  const {health,search} = await startService(t,{quality:'all',transport:'off'});
  assert.deepEqual((await health()).searchQuality, ['threatOrdering','cycleSearch','tacticalVerification']);
  const position = '000000000/000c00000/000000000/000000000/e00010000/007000000/700000000/000000000/00d800000/000050000';
  const reversible = {
    origin:'000000000/000c00000/000000000/000000000/e00000001/007000000/700000000/000800000/d00050000/000000000',
    first:'black', moves:['3738','4849','3839','4948','3938','4849','0828','8444'],
  };
  const response = await search(1000,{board:position.split('/').map(r=>[...r].map(p=>parseInt(p,16))),
    turn:'black',hintDepth:7,reversible});
  assert.equal(response.status,200);
  const actual=await response.json();
  const args=['search',position,'black','7','0','1','--fixed-depth','--quiet-plies','8','--reversible',
    [reversible.origin,'black',reversible.moves.join('')].join(',')];
  const compare = flags => JSON.parse(execFileSync(exe,[...args,...flags,'--diagnostics','lite'],{
    env:{...process.env,CHESS_CPP_STABLE_ROOT:'1',CHESS_CPP_SKIP_ROOT_GRAPH:'1'},windowsHide:true,encoding:'utf8',
  })).result;
  const expected=compare(['--threat-ordering','1','--cycle-search','1','--tactical-verification','1']);
  assert.notEqual(expected.nodes,compare([]).nodes);
  assert.deepEqual([actual.move,actual.score,actual.depth,actual.nodes],
    [expected.bestMove,expected.score,expected.completedDepth,expected.nodes]);
});

test('a server configured with an unsupported experiment fails clearly at startup', async t => {
  await assert.rejects(startService(t,{executable:process.execPath,quality:'cycleSearch'}),/不支持 --cycle-search/);
});
