import assert from 'node:assert/strict';
import test from 'node:test';
import { moveKey } from '../src/xiangqi/engine/repetition.js';
import { choosePonderReply, runPonder } from '../src/xiangqi/ponder.ts';

const board = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321'
  .split('/').map(row => Array.from(row, digit => parseInt(digit, 16)));
const input = { board, red: true, timeMs: 5000, cppThreads: 4, book: true, ply: 12, history: [15n] };
const move = (fx, fy, tx, ty) => ({ from: { col: fx, row: fy }, to: { col: tx, row: ty } });
const key = ({from, to}) => moveKey(from.col, from.row, to.col, to.row);
const left = move(1,7,4,7), right = move(7,7,4,7), rook = move(0,9,0,8);
const reply = move(1,2,4,2);
function result({from, to}, depth = 10) {
  return { best: {fx:from.col, fy:from.row, tx:to.col, ty:to.row, depth, score:12},
    timing: { path:'cpp', budget:5000, workers:1 } };
}
function childFor({from, to}) {
  const next = board.map(row => row.slice());
  next[to.row][to.col] = next[from.row][from.col];
  next[from.row][from.col] = 0;
  return { board:next, red:false, ply:13, history:[15n, 35n],
    reversible:{origin:'start', first:'red', moves:[]}, banned:[key(move(8,0,8,1))] };
}

test('human candidates are tried once apiece, with legal replies matched to their moves', async () => {
  const published = new Map(), requests = [];
  const parent = {...input, timeMs:60000, banned:[key(rook)]};
  const search = async child => {
    assert.equal(child.timeMs, 5000);
    assert.equal(child.cppThreads, 1);
    assert.equal(child.book, false);
    requests.push(child);
    return result(reply);
  };
  await runPonder(parent, [rook,left,left,right], childFor, new AbortController().signal, search,
    (candidate, response) => published.set(key(candidate), response));
  assert.deepEqual([...published.keys()], [key(left), key(right)]);
  assert.deepEqual(published.get(key(right)), result(reply));
  assert.deepEqual(requests.map(r => r.board), [childFor(left).board, childFor(right).board]);
  assert.deepEqual(requests[0].history, [15n, 35n]);
  assert.deepEqual(requests[0].reversible, childFor(left).reversible);
  assert.deepEqual(requests[0].banned, childFor(left).banned);
  assert.equal(parent.book, true);
});

test('without a panel, predict then answer each branch in order, excluding the first prediction', async () => {
  const parent = {...input, banned:[key(rook)]};
  const searches = [], published = [];
  let busy = false;
  const search = async (position, signal) => {
    assert.equal(busy, false);
    busy = true;
    await Promise.resolve();
    assert.equal(signal.aborted, false);
    searches.push(position);
    busy = false;
    return result(position.red ? (position.banned.includes(key(left)) ? right : left) : reply);
  };
  await runPonder(parent, [], childFor, new AbortController().signal, search, m => published.push(m));
  assert.deepEqual(published, [left, right]);
  assert.deepEqual(searches.map(p => [p.red,p.timeMs]), [[true,300],[false,5000],[true,300],[false,5000]]);
  assert.deepEqual(searches[0].banned, [key(rook)]);
  assert.deepEqual(searches[2].banned, [key(rook),key(left)]);
  assert.deepEqual(parent.banned, [key(rook)]);
});

test('stopping a running prediction or branch prevents publishing and starting another search', async () => {
  for (const candidates of [[], [left,right]]) {
    const controller = new AbortController();
    let calls = 0, finish;
    const search = () => { calls++; return new Promise(resolve => { finish = resolve; }); };
    const running = runPonder(input, candidates, childFor, controller.signal, search, () => assert.fail());
    controller.abort();
    finish(result(candidates.length ? reply : left));
    await running;
    assert.equal(calls,1);
    await runPonder(input, candidates, childFor, controller.signal, () => assert.fail(), () => assert.fail());
  }
});

test('unavailable backend stops work; terminal candidate does not launch an AI response search', async () => {
  const published = [], requests = [];
  await runPonder(input, [], childFor, new AbortController().signal, async r => {
    requests.push(r); return null;
  }, () => assert.fail());
  assert.equal(requests.length,1);
  await runPonder({...input, timeMs:100}, [left,right], m => m===left ? null : childFor(m),
    new AbortController().signal, async r => { requests.push(r); return result(reply); },
    m => published.push(m));
  assert.deepEqual(published,[right]);
  assert.equal(requests.length,2);
  assert.equal(requests[1].timeMs,100);
});

test('reject illegal, banned and incomplete AI responses; accept proven tablebase answers', async () => {
  for (const rejected of [result(move(1,2,2,3)), result(left), result(move(8,0,8,1)), result(reply,0)]) {
    await runPonder(input, [left], childFor, new AbortController().signal, async () => rejected, () => assert.fail());
  }
  const solved = result(reply,0);
  solved.timing.graph = {distance:3, cached:true, positions:17};
  let found;
  await runPonder(input,[left],childFor,new AbortController().signal,async()=>solved,(_move,r)=>{found=r;});
  assert.equal(found,solved);
});

test('on a predicted move keep a deeper completed reply or a tablebase answer, with separate timings', () => {
  const actual = result(left,10);
  actual.timing.searchMs = 4980;
  actual.timing.workers = 2;
  for (const d of [9,10]) assert.equal(choosePonderReply(actual,result(reply,d)),actual);
  assert.equal(choosePonderReply(actual),actual);
  const deeper = result(reply,11);
  deeper.timing.searchMs = 4800;
  const selected = choosePonderReply(actual,deeper);
  assert.equal(selected.best,deeper.best);
  assert.equal(selected.timing.searchMs,4980);
  assert.equal(selected.timing.ponderMs,4800);
  assert.equal(selected.timing.workers,2);
  const solved = result(reply,0);
  solved.timing.graph = {distance:null, cached:false, positions:120};
  assert.equal(choosePonderReply(actual,solved).timing.graph,solved.timing.graph);
});

test('equal-depth C++ replies prefer the higher turn score and keep the live move on ties', () => {
  const live = result(left,10);
  live.best.score = -219;
  for (const [score, selected] of [[-227,false],[-219,false],[-109,true]]) {
    const ready = result(right,10);
    ready.best.score = score;
    assert.equal(choosePonderReply(live,ready).best,selected ? ready.best : live.best);
  }
  const shallower = result(right,5);
  shallower.best.score = 900;
  assert.equal(choosePonderReply(live,shallower),live);
  assert.equal(choosePonderReply(live,result(left,10)),live);
});

test('only the chosen search can claim a teacher or study ordering hint', () => {
  const live = result(left,10), ready = result(right,11);
  live.timing.teacherHint='1747';
  ready.timing.endgameHint=key(right);
  const chosen=choosePonderReply(live,ready);
  assert.equal(chosen.timing.teacherHint,undefined);
  assert.equal(chosen.timing.endgameHint,key(right));
  assert.equal(choosePonderReply(live,result(right,9)).timing.teacherHint,'1747');
  live.timing.tablebase={outcome:1,distance:4};
  assert.equal(choosePonderReply(live,ready),live);
});

test('the live engine owns book, proof, mate and fallback decisions', () => {
  const deep = result(reply,15);
  for (const special of [{book:'chessdb-opening'}, {graph:{}}, {proven:true}, {path:'sync'}]) {
    const actual = result(left,9);
    Object.assign(actual.timing,special);
    assert.equal(choosePonderReply(actual,deep),actual);
  }
  for (const score of [-998998,998998,-997903,997903]) {
    const actual = result(left,9);
    actual.best.score = score;
    assert.equal(choosePonderReply(actual,deep),actual);
  }
  const terminal = {...result(left,9), best:null};
  assert.equal(choosePonderReply(terminal,deep),terminal);
  const actual = result(left,9);
  for (const special of [{path:'worker'}, {book:'chessdb-endgame'}, {workers:4}]) {
    const prepared = result(reply,15);
    Object.assign(prepared.timing,special);
    assert.equal(choosePonderReply(actual,prepared),actual);
  }
});
