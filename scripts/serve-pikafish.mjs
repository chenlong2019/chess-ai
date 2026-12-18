#!/usr/bin/env node
/**
 * Local Pikafish service for the web build.
 *
 * Keeps three pikafish.exe UCCI processes alive: one for playing searches,
 * one for speculative analysis (candidate moves / trend / self-analysis) and
 * one for the on-board score (single PV, deeper). UCCI has per-process state,
 * so isolating the three stops analysis requests from starving or
 * interrupting the playing AI, and stops a playing search from holding up
 * the study panels. Each pool is still serial: a newer position stops the
 * previous search and drains its bestmove first.
 *
 * The reply shape matches the iOS XQPikafishBridge, so study tools can switch
 * to Pikafish in the browser without any native module. The engine and its
 * NNUE file stay on this machine; the browser only sends a board position.
 *
 *   npm run pikafish:serve
 *   PIKAFISH_EXE=/path/to/pikafish.exe PIKAFISH_PORT=8788 npm run pikafish:serve
 *   PIKAFISH_PLAY_THREADS=2 PIKAFISH_ANALYSIS_THREADS=4 npm run pikafish:serve
 */
import { createInterface } from 'node:readline';
import { SearchPriority, engineFingerprint } from './search-priority.mjs';
import { createServer } from 'node:http';
import { createWriteStream, existsSync } from 'node:fs';
import { access, mkdir, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  process.env.PIKAFISH_EXE,
  join(root, 'tools', 'pikafish' + (process.platform === 'win32' ? '.exe' : '')),
  resolve(root, '..', 'Pikafish', 'src', 'pikafish' + (process.platform === 'win32' ? '.exe' : '')),
].filter(Boolean);
const exe = resolve(candidates.find(p => existsSync(p)) ?? candidates[0]);
await access(exe).catch(() => { throw Error(`找不到 Pikafish 可执行文件：${candidates.join(' / ')}；请设置 PIKAFISH_EXE`); });
const cwd = dirname(exe);
const nnue = resolve(process.env.PIKAFISH_NNUE ?? join(cwd, 'pikafish.nnue'));
await access(nnue).catch(() => { throw Error(`找不到 NNUE 权重：${nnue}；请设置 PIKAFISH_NNUE`); });

const cpuCount = (await import('node:os')).cpus().length;
const setting = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
const poolConfig = {
  play: {threads: setting('PIKAFISH_PLAY_THREADS', Math.min(2, cpuCount)), hash: setting('PIKAFISH_PLAY_HASH', 128)},
  analysis: {threads: setting('PIKAFISH_ANALYSIS_THREADS', Math.min(4, cpuCount)), hash: setting('PIKAFISH_ANALYSIS_HASH', 256)},
  score: {threads: setting('PIKAFISH_SCORE_THREADS', Math.min(2, cpuCount)), hash: setting('PIKAFISH_SCORE_HASH', 128)},
};

const host = process.env.PIKAFISH_HOST ?? '0.0.0.0';
const port = Number(process.env.PIKAFISH_PORT ?? 8788);
const logDir = join(root, 'logs');
await mkdir(logDir, {recursive:true});
const logfile = createWriteStream(join(logDir, 'pikafish.log'), {flags:'a'});
logfile.on('error', error => console.error('pikafish log:', error.message));
function log(message) {
  const line = new Date().toISOString() + ' ' + message;
  console.log(line);
  if (!logfile.destroyed) logfile.write(line + '\n');
}

// Project board codes 1..7 are red, 8..14 black. Pikafish PieceToChar is
// " RACPNBK racpnbk", so this maps the project's R N B A K C P order.
const kPieceChar = ['0','R','N','B','A','K','C','P','r','n','b','a','k','c','p'];
const pieceCode = ch => ch >= '0' && ch <= '9' ? +ch : ch >= 'a' && ch <= 'e' ? 10 + ch.charCodeAt(0) - 97 : -1;

/** Hex 10x9 board -> UCCI FEN. Input rows already run from FEN rank 9 to 0. */
function ucciFen(board, black, quietPlies) {
  if (typeof board !== 'string' || board.length !== 99) throw Error('棋盘必须是 10×9 的十六进制编码');
  const ranks = [];
  for (let fy = 0; fy < 10; fy++) {
    let rank = '', empty = 0;
    for (let fx = 0; fx < 9; fx++) {
      const code = pieceCode(board[fy * 10 + fx]);
      if (code < 0 || code > 14) throw Error('棋子编码无效');
      if (code === 0) { empty++; continue; }
      if (empty) { rank += empty; empty = 0; }
      rank += kPieceChar[code];
    }
    if (empty) rank += empty;
    ranks.push(rank);
  }
  // Pikafish counts 120 half-moves before the rule draw, the project 60.
  const rule60 = Math.min(119, Math.max(0, Number(quietPlies) || 0) * 2);
  return `${ranks.join('/')} ${black ? 'b' : 'w'} - - ${rule60} 1`;
}

/** UCCI "e2c0" -> project "fxfytxty" (row 0 is FEN rank 9). */
function projectMove(uci) {
  if (!/^[a-i][0-9][a-i][0-9]$/.test(uci)) return null;
  const fx = uci.charCodeAt(0) - 97, r1 = +uci[1];
  const tx = uci.charCodeAt(2) - 97, r2 = +uci[3];
  return `${fx}${9 - r1}${tx}${9 - r2}`;
}

/** Project "fxfytxty" -> UCCI "e2c0" (row 0 is FEN rank 9). */
function ucciMove(move) {
  const [fx, fy, tx, ty] = Array.from(move, Number);
  return String.fromCharCode(97 + fx) + (9 - fy) + String.fromCharCode(97 + tx) + (9 - ty);
}

/** UCI score cp / mate -> the native bridge's score + matePlies convention. */
function parseScore(tokens, at) {
  const kind = tokens[at], value = Number(tokens[at + 1]);
  if (!Number.isFinite(value)) return null;
  if (kind === 'cp') return {score: value};
  if (kind === 'mate') {
    // uci.cpp: m = (plies > 0 ? plies + 1 : plies) / 2
    const plies = value > 0 ? 2 * value - 1 : 2 * value;
    return {score: plies > 0 ? 100000 : -100000, matePlies: Math.abs(plies)};
  }
  return null;
}

let sequence = 0;

/** One independent UCCI engine + its serial search session. */
function createPool(name, {threads, hash}) {
  return {name, threads, hash, child: null, lines: null, ready: false, version: 'Pikafish',
    job: null, waiters: new Map(), idleWaiters: new Map()};
}
// Allocate at most three extra processes, only when a web test uses them.
// Each seat keeps its own hash across moves, never sharing the judge's search.
const arenaPools = new Map();
const arenaThreads = Math.min(32, cpuCount);
const pools = {
  play: createPool('play', poolConfig.play),
  analysis: createPool('analysis', poolConfig.analysis),
  score: createPool('score', poolConfig.score),
};

function send(pool, command) {
  if (!pool.child?.stdin.writable) throw Error('Pikafish 进程已退出');
  pool.child.stdin.write(command + '\n');
}

function flushIdle(pool, reason) {
  const waiting = Array.from(pool.idleWaiters.values());
  pool.idleWaiters.clear();
  waiting.forEach(({resolve, reject}) => reason ? reject(reason) : resolve());
}

/** Wait until the previous search really ended, so commands cannot interleave. */
function waitForIdle(pool, signal) {
  if (!pool.job) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => { signal.removeEventListener('abort', cancel); resolve(); };
    const cancel = () => { pool.idleWaiters.delete(ticket); reject(Error('cancelled')); };
    const ticket = {resolve: done, reject: cancel};
    pool.idleWaiters.set(ticket, ticket);
    signal.addEventListener('abort', cancel, {once:true});
  });
}

/** End the engine session; only then may another search send commands. */
function finishJob(pool, error) {
  const job = pool.job;
  if (!job || job.ended) return;
  job.ended = true;
  clearTimeout(job.timer);
  pool.job = null;
  job.settle(error);
  flushIdle(pool);
}

function startEngine(pool) {
  const child = spawn(exe, [], {cwd, windowsHide:true, stdio:['pipe','pipe','pipe']});
  pool.child = child;
  pool.ready = false;
  log(`[${pool.name}] engine started pid=${child.pid} threads=${pool.threads} hash=${pool.hash}MiB nnue=${basename(nnue)} (${Math.round(nnueSize / 1048576)} MiB)`);
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
  child.once('error', err => failEngine(pool, err));
  child.once('close', (code, signal) => {
    // A replaced/restarted engine must not fail the new process.
    if (pool.child !== child) return;
    failEngine(pool, Error(`engine exited ${signal ?? code}${stderr ? ': ' + stderr.trim() : ''}`));
  });
  pool.lines = createInterface({input:child.stdout, crlfDelay:Infinity});
  pool.lines.on('line', line => { if (pool.child === child) onLine(pool, line); });
  send(pool, 'uci');
  if (resolve(nnue) !== join(cwd, 'pikafish.nnue')) send(pool, `setoption name EvalFile value ${nnue}`);
  send(pool, `setoption name Threads value ${pool.threads}`);
  send(pool, `setoption name Hash value ${pool.hash}`);
  send(pool, 'isready');
}

function failEngine(pool, error) {
  log(`[${pool.name}] engine error ${error.message}`);
  pool.ready = false;
  const waiting = Array.from(pool.waiters.values());
  pool.waiters.clear();
  waiting.forEach(({reject}) => reject(Error('Pikafish 进程异常退出：' + error.message)));
  const job = pool.job;
  pool.job = null;
  if (job) { clearTimeout(job.timer); job.settle(Error('Pikafish 进程异常退出')); }
  flushIdle(pool, Error('Pikafish 进程异常退出'));
  const child = pool.child;
  pool.child = undefined;
  child?.kill();
  // Restart lazily on the next request for this pool.
}

function onLine(pool, line) {
  if (line.startsWith('id name ')) pool.version = line.slice(8);
  else if (line === 'uciok') log(`[${pool.name}] uci ready ${pool.version}`);
  else if (line === 'readyok') {
    pool.ready = true;
    const waiting = Array.from(pool.waiters.values());
    pool.waiters.clear();
    waiting.forEach(({resolve: done}) => done());
  }
  const job = pool.job;
  if (!job) return;
  if (line.startsWith('info ')) {
    const tokens = line.trim().split(/\s+/);
    if (tokens[1] === 'string') return;
    const at = key => tokens.indexOf(key);
    const depth = Number(tokens[at('depth') + 1]);
    const scoreAt = at('score');
    const parsed = scoreAt >= 0 ? parseScore(tokens, scoreAt + 1) : null;
    const multiPv = Number(tokens[at('multipv') + 1] ?? 1);
    const nodes = Number(tokens[at('nodes') + 1]);
    const pvAt = at('pv');
    const pv = pvAt >= 0 ? tokens.slice(pvAt + 1) : [];
    if (!Number.isInteger(depth) || !parsed) return;
    const snap = job.snapshot;
    // An "info depth N" line means depth N completed for one PV line. Scores
    // from different iterations must never be ranked together: keep the
    // deepest completed depth and only report candidates reached at it.
    snap.maxDepth = Math.max(snap.maxDepth, depth);
    if (Number.isSafeInteger(nodes) && nodes >= 0) snap.nodes = nodes;
    if (multiPv === 1 && depth >= snap.depth) {
      snap.depth = depth;
      snap.score = parsed.score;
      snap.matePlies = parsed.matePlies;
    }
    if (job.hints && pv.length) {
      const root = pv[0];
      if (!/^[a-i][0-9][a-i][0-9]$/.test(root)) return;
      const old = snap.candidates.get(multiPv);
      if (!old || depth >= old.depth)
        snap.candidates.set(multiPv, {move: projectMove(root), score: parsed.score,
          depth, ...(parsed.matePlies !== undefined ? {matePlies: parsed.matePlies} : {})});
    }
    return;
  }
  if (line.startsWith('bestmove ')) {
    job.bestmove = line.split(/\s+/)[1];
    finishJob(pool);
  }
}

async function ensureEngine(pool, signal) {
  if (!pool.child) startEngine(pool);
  if (pool.ready) return;
  if (signal.aborted) throw Error('Search cancelled');
  await new Promise((done, reject) => {
    const cancel = () => { pool.waiters.delete(ticket); reject(Error('Search cancelled')); };
    const ticket = {resolve: () => { signal.removeEventListener('abort', cancel); done(); }, reject};
    pool.waiters.set(ticket, ticket);
    signal.addEventListener('abort', cancel, {once:true});
  });
}

function validate(body) {
  const fen = ucciFen(body.board, body.black === true, body.quietPlies);
  const timeMs = Number(body.timeMs);
  if (!Number.isFinite(timeMs) || timeMs < 1 || timeMs > 60000) throw Error('timeMs 须在 1–60000 ms');
  const hints = body.hints === true;
  const quick = body.quick === true;
  const multiPv = hints ? Math.max(1, Math.min(128, Math.round(Number(body.multiPv) || 12))) : 1;
  // Clients may route a study request to a dedicated pool. Unknown values
  // fall back to the historical hints -> analysis / otherwise play split.
  const pool = ['play', 'analysis', 'score'].includes(body.pool)
    ? body.pool : (hints ? 'analysis' : 'play');
  // Root moves to apply before searching: the incremental scheduler deepens
  // one candidate at a time via `position fen ... moves <move>`.
  const rawMoves = body.moves === undefined ? [] : body.moves;
  if (!Array.isArray(rawMoves) || rawMoves.length > 128 ||
      !rawMoves.every(move => typeof move === 'string' && /^[0-8][0-9][0-8][0-9]$/.test(move)))
    throw Error('moves 须为不超过 128 个 4 位着法');
  const moves = rawMoves.map(ucciMove);
  if (body.hintDepth !== undefined) throw Error('Pikafish 引擎不支持固定深度提示');
  if (body.blindTest) throw Error('Pikafish 引擎不支持无库测试');
  const {arenaRole, gameId, threads} = body;
  if (arenaRole !== undefined) {
    if (!['A', 'B', 'judge'].includes(arenaRole) || typeof gameId !== 'string' || !/^[a-z0-9]{1,64}$/.test(gameId))
      throw Error('无效的对弈测试参数');
    if (!Number.isInteger(threads) || threads < 1 || threads > 32) throw Error('测试线程数应为 1–32');
  }
  return {fen, timeMs, hints, quick, multiPv, pool, moves, arenaRole, gameId, threads: Math.min(threads, arenaThreads)};
}

/**
 * One UCCI search at a time per pool. UCCI has per-process state: sending
 * `position` or `go` while a search is running makes the next `bestmove`
 * belong to the wrong request (a playing AI then plays a stale, shallow move).
 * Always stop and drain the previous search before issuing new commands.
 */
async function search(input, signal, background) {
  const {fen, timeMs, hints, quick, multiPv, pool: poolName, moves, arenaRole, gameId, threads} = input;
  if (arenaRole && !arenaPools.has(arenaRole)) {
    arenaPools.set(arenaRole, createPool(`arena-${arenaRole}`, {threads, hash:128}));
  }
  const pool = arenaRole ? arenaPools.get(arenaRole) : pools[poolName];
  await ensureEngine(pool, signal);
  if (signal.aborted) throw Error('cancelled');
  if (pool.job) {
    if (arenaRole && !pool.job.settled) throw Error('此测试席位正在搜索，请稍后重试');
    const previous = pool.job;
    try { send(pool, 'stop'); } catch { /* engine already gone */ }
    previous.settle(Error('cancelled'));
    await waitForIdle(pool, signal);
  }
  if (signal.aborted || pool.job) throw Error('cancelled');
  if (arenaRole) {
    if (pool.threads !== threads) {
      send(pool, `setoption name Threads value ${threads}`);
      pool.threads = threads;
    }
    if (pool.gameId !== gameId) {
      send(pool, 'ucinewgame');
      pool.gameId = gameId;
    }
  }
  const started = Date.now();
  const snapshot = {score: 0, depth: 0, maxDepth: 0, nodes: 0, matePlies: undefined, candidates: new Map()};
  const id = ++sequence;
  const cancelledError = () => Object.assign(Error('cancelled'), {jobId: id});
  if (!background) log(`[${pool.name}] #${id} start fen=${fen} moves=${moves.join(',') || '-'} movetime=${timeMs} threads=${pool.threads} multiPv=${multiPv}`);
  const job = {snapshot, hints, bestmove: null, ended: false, settled: false, settle: null, timer: null};
  await new Promise((done, reject) => {
    const settle = error => {
      if (job.settled) return;
      job.settled = true;
      signal.removeEventListener('abort', cancel);
      error ? reject(error) : done();
    };
    job.settle = settle;
    const cancel = () => {
      try { send(pool, 'stop'); } catch { /* engine already gone */ }
      settle(cancelledError());
    };
    signal.addEventListener('abort', cancel, {once:true});
    job.timer = setTimeout(() => { log(`[${pool.name}] #${id} timeout, restarting engine`); failEngine(pool, Error('engine timeout')); }, timeMs + 5000);
    pool.job = job;
    try {
      send(pool, `position fen ${fen}${moves.length ? ' moves ' + moves.join(' ') : ''}`);
      send(pool, `setoption name MultiPV value ${multiPv}`);
      send(pool, `go movetime ${timeMs}`);
    } catch (error) { finishJob(pool, error); }
  });
  const move = projectMove(job.bestmove);
  if (!move) throw Object.assign(Error('Pikafish 未返回有效着法'), {jobId: id});
  // multiPV 1 is emitted at every completed depth, so its last score belongs
  // to maxDepth. Report that layer as the score's depth.
  const reply = {move, score: snapshot.score, depth: snapshot.maxDepth, ...(arenaRole ? {arenaRole} : {}),
    nodes: snapshot.nodes, threads: pool.threads, elapsedMs: Date.now() - started,
    ...(snapshot.matePlies !== undefined ? {matePlies: snapshot.matePlies} : {})};
  if (hints) reply.candidates = Array.from(snapshot.candidates.entries())
    .filter(([, row]) => quick || row.depth === snapshot.maxDepth)
    .sort(([a], [b]) => a - b).map(([, row]) => row);
  if (!background) log(`[${pool.name}] #${id} done move=${move} score=${reply.score} depth=${reply.depth} candidates=${reply.candidates?.length ?? 0} ms=${reply.elapsedMs}`);
  return reply;
}

const nnueSize = (await stat(nnue)).size;
log(`cpuCount=${cpuCount} play=${poolConfig.play.threads}t/${poolConfig.play.hash}MiB analysis=${poolConfig.analysis.threads}t/${poolConfig.analysis.hash}MiB score=${poolConfig.score.threads}t/${poolConfig.score.hash}MiB`);
Object.values(pools).forEach(startEngine);

const priority = new SearchPriority();
const {engineBuild,current} = await engineFingerprint([exe,nnue]);
const server = createServer(async (req, res) => {
  let background = false;
  const reply = (status, data) => {
    if (background && status === 200) {
      if (!current()) {status=409; data={error:'BUILD_CHANGED'};}
      else res.setHeader('X-XQ-Build', engineBuild);
    }
    if (!res.destroyed) res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'}).end(JSON.stringify(data));
  };
  try {
    if (req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (!['http:', 'https:'].includes(origin.protocol) || origin.hostname !== new URL('http://' + req.headers.host).hostname)
        return reply(403, {error:'请通过相同主机名访问页面和服务'});
      res.setHeader('Access-Control-Allow-Origin', origin.origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.url === '/health' && req.method === 'GET') return reply(200, {
      backgroundPriority:current() ? 1 : 0, engineBuild,
      engine: 'pikafish', version: pools.play.version, nnue: basename(nnue), nnueBytes: nnueSize,
      ready: Object.values(pools).every(pool => pool.ready), multiPv: 128, cpuCount, arenaThreads,
      pools: Object.fromEntries(Object.values(pools).map(pool => [pool.name,
        {ready:pool.ready, busy:pool.job !== null, threads:pool.threads, hash:pool.hash, version:pool.version}])),
    });
    if (req.url !== '/api/search') return reply(404, {error:'接口不存在'});
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      return res.writeHead(204).end();
    }
    if (req.method !== 'POST') return reply(405, {error:'需要 POST'});
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415, {error:'需要 application/json'});
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 32768) return reply(413, {error:'请求过大'});
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); }
    catch { return reply(400, {error:'请求体不是合法 JSON'}); }
    const input = validate(body);
    const controller = new AbortController();
    const ticket = await priority.enter(req,controller);
    if (!ticket) return reply(429,{error:'PREEMPTED'});
    background = ticket.background;
    if (background && (!current() || (req.headers['x-xq-build'] && req.headers['x-xq-build'] !== engineBuild))) {
      ticket.release();
      return reply(409,{error:'BUILD_CHANGED'});
    }
    const closed = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', closed);
    try {
      if (res.destroyed) return;
      const result = await search(input, controller.signal, background);
      if (controller.signal.reason==='PREEMPTED') return reply(429,{error:'PREEMPTED'});
      if (!controller.signal.aborted) reply(200, result);
    } catch (error) {
      if (controller.signal.reason==='PREEMPTED') return reply(429,{error:'PREEMPTED'});
      // Cancellation is expected (new position or client abort). A 4xx here
      // only produces console noise, so cancelled replies are silent 200s.
      if (error.skipped || error.message === 'cancelled') return reply(200, {cancelled:true});
      log(`${error.jobId ? '#' + error.jobId + ' ' : ''}stop ${error.message}`);
      if (!controller.signal.aborted) reply(503, {error: error.message});
    } finally {
      ticket.release();
      res.off('close', closed);
    }
  } catch (error) { reply(400, {error: error.message}); }
}).listen(port, host, () => log(`pikafish HTTP http://${host}:${server.address().port} exe=${exe}`));
