import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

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

async function startService(t, {nodeArgs=[], transport, onLine, executable=exe}={}) {
  const env = {...process.env, CHESS_CPP_EXE:executable, CHESS_CPP_HOST:'127.0.0.1', CHESS_CPP_PORT:'0',
    CHESS_CPP_NNUE:'', CHESS_CPP_WEIGHTS:''};
  if (transport === undefined) delete env.CHESS_CPP_CHESSDB;
  else env.CHESS_CPP_CHESSDB = transport;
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

test('HTTP searches reuse workers, enforce capacity, and recover after cancellation and failure', {
  skip: !existsSync(exe) && 'Build chess-cpp to test its HTTP service',
}, async t => {
  const {health, search, pids} = await startService(t);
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
  assert.equal(mate.move, '8747');
  assert.ok(mate.proven && mate.depth < 64 && mate.score > 998900);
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
  assert.equal(pids.length, 0);
});
