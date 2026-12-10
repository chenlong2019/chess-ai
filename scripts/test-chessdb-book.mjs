import assert from 'node:assert/strict';
import test from 'node:test';
import { moveKey } from '../src/xiangqi/engine/repetition.js';
import { readFen } from '../src/xiangqi/recordFormat.ts';
import { cloudBookPhase, queryCloudBook } from './chessdb-book.mjs';
import { createCloudBookLookup } from '../src/xiangqi/cloudBook.ts';

const startFen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR';
const endFen = '9/4k4/5a3/9/9/9/9/5N3/7p1/3K5';
const start = readFen(startFen + ' w').board;
const end = readFen(endFen + ' w').board;
const opening = { phase: 'opening', board: start, turn: 'red' };
const endgame = { phase: 'endgame', board: end, turn: 'red' };
const rows = board => board.split('/').map(row => Array.from(row, piece => parseInt(piece, 16)));
const query = (body, args = opening) => queryCloudBook(args, async () => new Response(body));

test('phase bounds include ply 14, five pieces, and fewer than six rooks, horses and cannons', () => {
  for (const board of [start, rows(start)]) {
    for (const ply of [0, 14]) assert.equal(cloudBookPhase({ board, ply }), 'opening');
    for (const ply of [15, 1.5, -1, null, undefined, NaN, Infinity, '3'])
      assert.equal(cloudBookPhase({ board, ply }), null);
    assert.equal(cloudBookPhase({ board, ply: 0, book: false }), null);
  }
  const fiveMajors = readFen('4k4/9/9/9/1rcRNC3/9/9/9/9/3K5 w').board;
  const sixMajors = readFen('4k4/9/9/9/1rcRNCn2/9/9/9/9/3K5 w').board;
  assert.equal(cloudBookPhase({ board: fiveMajors, ply: 0 }), 'endgame');
  assert.equal(cloudBookPhase({ board: sixMajors, ply: 0 }), 'opening');
  assert.equal(cloudBookPhase({ board: sixMajors, ply: 15 }), null);
  for (const board of [end, rows(end)]) {
    assert.equal(cloudBookPhase({ board }), 'endgame');
    assert.equal(cloudBookPhase({ board, ply: 250 }), 'endgame');
    assert.equal(cloudBookPhase({ board, book: false }), null);
  }
  assert.equal(cloudBookPhase({ board: end.replace('e', '0'), ply: 0 }), null);
  for (const board of [null, start + '\n', [], new Array(10), rows(start).fill(Array(9).fill(15))])
    assert.equal(cloudBookPhase({ board, ply: 0 }), null);
});

test('HTTPS querybest uses two-field FEN, ICCS ban order and the caller’s signal for either side', async () => {
  const banned = [moveKey(0, 6, 0, 5), moveKey(4, 3, 4, 4)];
  const signal = new AbortController().signal;
  for (const [turn, side, body, expected] of [
    ['red', 'w', 'move:c3c4\0', '2625'], ['black', 'b', 'move:c6c5\0', '2324'],
  ]) {
    let request;
    const result = await queryCloudBook({ ...opening, turn, banned, signal }, async (url, options) => {
      request = { url, options };
      return new Response(body);
    });
    assert.equal(result, expected);
    assert.equal(request.url.origin + request.url.pathname, 'https://www.chessdb.cn/chessdb.php');
    assert.deepEqual(Object.fromEntries(request.url.searchParams), {
      action: 'querybest', learn: '0', board: startFen + ' ' + side, ban: 'move:a3a4|move:e6e5',
    });
    assert.equal(request.options.method, 'GET');
    assert.equal(request.options.redirect, 'error');
    assert.equal(request.options.credentials, 'omit');
    assert.equal(request.options.signal, signal);
  }
});

test('endgame responses use the DTM table and accept the live NUL-terminated reply', async () => {
  let request;
  const result = await queryCloudBook({ ...endgame, transport: 'http' }, async url => {
    request = url;
    return new Response(' \tegtb:f2h1\0\r\n');
  });
  assert.equal(result, '5778');
  assert.equal(request.origin + request.pathname, 'http://www.chessdb.cn/chessdb.php');
  assert.deepEqual(Object.fromEntries(request.searchParams), {
    action: 'querybest', learn: '0', board: endFen + ' w', endgame: '1', egtbmetric: 'dtm',
  });
});

test('only a single, properly tagged, legal move for the side to play can be used', async () => {
  for (const body of ['unknown', 'search:c3c4', 'egtb:c3c4', 'move:c3c4|move:a3a4', 'move:c3c4\nmove:a3a4',
    'move:c3c4\0hidden', 'move:c3c4\0\0', 'move:c3c4\u00a0', 'move:C3C4', 'move:j3c4', 'move:c3c10',
    'move:c3c3', 'move:c6c5', 'move:c4c5', 'move:c3c6', 'move:b0d1', 'move:a0b0', ''])
    assert.equal(await query(body), null, JSON.stringify(body));
  assert.equal(await query('move:f2h1', endgame), null);
  assert.equal(await query('search:f2h1|search:f2d1', endgame), null);
  assert.equal(await query('egtb:f2h1', { ...endgame, banned: [moveKey(5, 7, 7, 8)] }), null);
  const pinned = readFen('4k4/9/9/9/4R4/9/9/9/9/4K4 w').board;
  assert.equal(await query('egtb:e5f5', { ...endgame, board: pinned }), null);
  assert.equal(await query('egtb:e5e9', { ...endgame, board: pinned }), null);
});

test('invalid inputs, disallowed transports and pre-aborted requests never reach fetch', async () => {
  let calls = 0;
  for (const args of [{ transport: 'https://elsewhere' }, { transport: null }, { phase: 'middle' }, { turn: 'w' },
    { board: start + '\n' }, { board: rows(start) }, { banned: [-1] }, { banned: [8100] }, { banned: ['1'] },
    { signal: AbortSignal.abort() }]) {
    assert.equal(await queryCloudBook({ ...opening, ...args }, async () => {
      calls++;
      return new Response('move:c3c4');
    }), null);
  }
  assert.equal(calls, 0);
});

test('fetch errors, non-success statuses, redirects and oversized streamed replies fall back', async () => {
  assert.equal(await queryCloudBook(opening, async () => { throw Error('TLS verification failed'); }), null);
  const controller = new AbortController();
  assert.equal(await queryCloudBook({ ...opening, signal: controller.signal }, async () => {
    controller.abort();
    return new Response('move:c3c4');
  }), null);
  for (const [status, headers, chunks] of [
    [302, { location: 'https://example.invalid/' }, []], [503, {}, []], [200, { 'content-length': '65536' }, []],
    [200, {}, [Buffer.alloc(1350, 32), Buffer.alloc(1350, 32)]],
  ]) {
    let cancelled = false;
    const body = new ReadableStream({
      start(c) { for (const chunk of chunks) c.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    assert.equal(await queryCloudBook(opening, async () => new Response(body, { status, headers })), null);
    assert.equal(cancelled, true);
  }
  assert.equal(await queryCloudBook(opening, async () => new Response(null, { status: 204 })), null);
  const failedBody = new ReadableStream({ start(c) { c.error(Error('socket closed')); } });
  assert.equal(await queryCloudBook(opening, async () => new Response(failedBody)), null);
});

test('onUnavailable distinguishes service errors from normal misses and invalid book replies', async () => {
  for (const [status, expected] of [[204, 0], [400, 0], [404, 0], [408, 1], [429, 1], [500, 1], [503, 1]]) {
    let warnings = 0;
    const args = { ...opening, onUnavailable: () => warnings++ };
    assert.equal(await queryCloudBook(args, async () => new Response(null, { status })), null);
    assert.equal(warnings, expected, String(status));
  }
  let warnings = 0;
  const args = { ...opening, onUnavailable: () => warnings++ };
  for (const miss of ['unknown', 'search:c3c4', 'move:c6c5', 'move:c3c4|move:a3a4', ' '.repeat(4096)])
    assert.equal(await query(miss, args), null);
  assert.equal(await query('move:c3c4', args), '2625');
  assert.equal(warnings, 0);
  assert.equal(await queryCloudBook(args, async () => { throw new TypeError('TLS handshake failed'); }), null);
  assert.equal(warnings, 1);
  const broken = new ReadableStream({ start(c) { c.error(Error('connection reset during read')); } });
  assert.equal(await queryCloudBook(args, async () => new Response(broken)), null);
  assert.equal(warnings, 2);
});

test('only an in-flight timeout starts backoff, including when a combined signal aborts', async () => {
  const timeout = new DOMException('deadline exceeded', 'TimeoutError');
  for (const [reason, expected] of [[undefined, 0], [Error('client disconnected'), 0], [timeout, 1]]) {
    const controller = new AbortController();
    const signal = AbortSignal.any([new AbortController().signal, controller.signal]);
    let warnings = 0;
    const args = { ...opening, signal, onUnavailable: () => warnings++ };
    assert.equal(await queryCloudBook(args, async () => {
      controller.abort(reason);
      throw new DOMException('stream aborted', 'AbortError');
    }), null);
    assert.equal(warnings, expected);
    let fetched = false;
    assert.equal(await queryCloudBook(args, async () => { fetched = true; }), null);
    assert.equal(fetched, false);
    assert.equal(warnings, expected);
  }
});

const lookupInput = {board:start, turn:'red', ply:0, budget:5000, reversible:{origin:start, first:'red', moves:[]}};

test('mobile phase settings apply before a network request or cache hit, and checks run on every allowed phase', async () => {
  let fetches = 0, checks = 0;
  const lookup = createCloudBookLookup('https', async url => {
    fetches++;
    assert.equal(url.protocol, 'https:');
    const token = url.searchParams.has('endgame') ? 'egtb:f2h1\0' : 'move:c3c4\0';
    // The Expo fetch reader exposes Uint8Array chunks. No Buffer or text() is required.
    return new Response(new ReadableStream({start(controller) {
      for (const part of [token.slice(0,3), token.slice(3)]) controller.enqueue(Uint8Array.from(part, s=>s.charCodeAt(0)));
      controller.close();
    }}));
  });
  const allowed = (move, signal) => { checks++; return !signal.aborted && ['2625','5778'].includes(move); };
  const args = {...lookupInput, allowed};
  const hit = await lookup({...args, endgame:false});
  assert.equal(hit.move,'2625');
  assert.equal(hit.book,'chessdb-opening');
  assert.equal(await lookup({...args, opening:false}),null);
  assert.equal(await lookup({...args, book:false}),null);
  assert.equal(await lookup({...args, reversible:undefined}),null);
  assert.equal(await lookup({...args, reversible:{...args.reversible,moves:Array(59).fill('0000')}}),null);
  assert.deepEqual([fetches,checks],[1,1]);
  assert.equal(await lookup({...args, allowed:() => false}),null);
  assert.equal(await lookup({...args, allowed:() => { throw Error('invalid local history'); }}),null);
  assert.equal((await lookup(args)).move,'2625');
  const ending = {...args, board:end, reversible:{origin:end,first:'red',moves:[]}};
  assert.equal(await lookup({...ending,endgame:false}),null);
  assert.equal((await lookup({...ending,opening:false})).book,'chessdb-endgame');
  assert.deepEqual([fetches,checks],[2,3]);
});

test('a network stall returns the local search budget and backs off even when the transport ignores abort', {timeout:2000}, async () => {
  let finish, remoteSignal, fetches = 0, checks = 0;
  const lookup = createCloudBookLookup('https', async (_url, {signal}) => {
    fetches++;
    remoteSignal = signal;
    return new Promise(resolve => { finish = resolve; });
  });
  const args = {...lookupInput, budget:100, allowed:() => { checks++; return true; }};
  assert.equal(await lookup(args),null);
  assert.equal(remoteSignal.aborted,true);
  finish(new Response('move:c3c4'));
  assert.equal(await lookup(args),null);
  await new Promise(resolve => setTimeout(resolve,0));
  assert.deepEqual([fetches, checks], [1, 0]);
});

test('canceling a mobile local-rule check returns promptly, and the next request rechecks the cached move', {timeout:2000}, async () => {
  let fetches = 0, release, entered, ruleSignal;
  const lookup = createCloudBookLookup('https', async () => { fetches++; return new Response('move:c3c4'); });
  const controller = new AbortController();
  const checking = new Promise(resolve => { entered = resolve; });
  const pending = lookup({...lookupInput, signal:controller.signal, allowed:(_move, signal) => {
    ruleSignal=signal;
    entered();
    return new Promise(resolve => { release = resolve; });
  }});
  await checking;
  controller.abort();
  assert.equal(await pending,null);
  assert.equal(ruleSignal.aborted,true);
  release(true);
  assert.equal((await lookup({...lookupInput, allowed:() => true})).move,'2625');
  assert.equal(fetches,1);
});
