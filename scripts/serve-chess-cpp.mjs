import { graphQuery } from './endgame-worker.mjs';
import { ruleHistoryArgs } from './cpp-rule-history.mjs';
import { qualityFlags, searchExperiments } from './cpp-search-quality.mjs';
import { basename, dirname, join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { access, mkdir, readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createWriteStream, existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { SearchPriority, engineFingerprint } from './search-priority.mjs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exe = process.env.CHESS_CPP_EXE ?? fileURLToPath(new URL(
  '../modules/xiangqi-engine/build/release/chess-cpp' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
await access(exe);
const tableExe=join(dirname(exe),'chess-tablebase'+(process.platform==='win32'?'.exe':''));
const tableDir=resolve(process.env.CHESS_TABLEBASE_DIR ?? join(dirname(exe),'..','tablebases'));
const guardDir=resolve(process.env.CHESS_GUARD_TABLEBASE_DIR ?? process.env.CHESS_TABLEBASE_DIR ?? join(dirname(exe),'..','tb-horse-guards'));
const hasTables=existsSync(tableExe) && existsSync(join(tableDir,'KK.xqt'));
const hasGuardTables=existsSync(tableExe) && existsSync(join(guardDir,'KK.xqt'));
// Only an offline, twice-reviewed candidate may affect ordering. Exact
// results take precedence and the C++ worker rechecks legality and history.
async function loadTeacherHints() {
  const file=join(tableDir,'teacher-hints.json');
  if (!hasTables || !existsSync(file)) return new Map();
  try {
    const {config,hints}=JSON.parse(await readFile(file,'utf8'));
    if (config?.version!==1 || !Array.isArray(config.budgets) || config.budgets.length!==2 ||
        !config.budgets.every(Number.isSafeInteger) || !(config.budgets[1]>config.budgets[0] && config.budgets[0]>0) ||
        !/^[0-9a-f]{64}$/.test(config.teacherSha256)) throw Error('无效的教师评分记录');
    return new Map(Object.entries(hints).filter(([,code])=>typeof code==='string' && /^[0-8]\d[0-8]\d$/.test(code)));
  } catch (error) {
    console.warn('已跳过教师排序文件',error.message);
    return new Map();
  }
}
const teacherHints=await loadTeacherHints();
const weights = process.env.CHESS_CPP_WEIGHTS ? resolve(process.env.CHESS_CPP_WEIGHTS) : null;
const nnue = process.env.CHESS_CPP_NNUE ? resolve(process.env.CHESS_CPP_NNUE) : null;
if (weights && nnue) throw Error('请只选择一种评估模型：CHESS_CPP_NNUE 或 CHESS_CPP_WEIGHTS');
const modelArgs = nnue ? ['--nnue', nnue] : weights ? ['--weights', weights] : [];
const searchQuality = searchExperiments(process.env.CHESS_CPP_SEARCH_QUALITY);
const qualityArgs = searchQuality.flatMap(name => [qualityFlags[name], '1']);
if (modelArgs.length) {
  try {
    await promisify(execFile)(exe, ['eval', 'start', 'red', ...modelArgs], {windowsHide:true, timeout:5000});
  } catch (error) {
    throw new Error(modelArgs[0] + ': ' + (error.stderr?.trim() || error.message));
  }
}
const host = process.env.CHESS_CPP_HOST ?? '0.0.0.0';
const port = Number(process.env.CHESS_CPP_PORT ?? 8787);
const configuredBookTransport = process.env.CHESS_CPP_CHESSDB;
const bookTransport = configuredBookTransport ?? 'http';
if (!['off', 'https', 'http'].includes(bookTransport)) throw Error('CHESS_CPP_CHESSDB 须为 off、https 或 http');
const lookupBook = bookTransport === 'off' ? null : (await import('./chessdb-book.mjs')).createBookLookup(bookTransport);
let active = 0;
let allocated = 0;
let sequence = 0;
const logical = availableParallelism();
const pool = Math.max(1, logical - 1);
const autoThreads = Math.max(1, Math.min(8, Math.floor(logical / 2)));
const logDir = new URL('../logs/', import.meta.url);
await mkdir(logDir, {recursive:true});
const logPath = fileURLToPath(new URL('chess-cpp.log', logDir));
const logfile = createWriteStream(logPath, {flags:'a'});
logfile.on('error', error => console.error('C++ log:', error.message));
function log(message) {
  const line = new Date().toISOString() + ' ' + message;
  console.log(line);
  if (!logfile.destroyed) logfile.write(line + '\n');
}

const run = promisify(execFile);
const engineEnv = {...process.env, CHESS_CPP_SKIP_ROOT_GRAPH:'1', CHESS_CPP_STABLE_ROOT:'1'};
const searchResult = /^bestmove (none|[0-8][0-9][0-8][0-9]) score (-?\d+) depth (\d+) nodes (\d+) ms (\d+)(?: threads (\d+))?(?: proven ([01]))?$/;
const searchWorkers = new Set();
const engineHelp = await run(exe, ['help'], {windowsHide:true, timeout:2000}).then(({stdout}) => stdout, () => '');
for (const name of searchQuality) {
  if (!engineHelp.includes(qualityFlags[name]))
    throw Error(`当前 C++ 引擎不支持 ${qualityFlags[name]}，请重新构建引擎或关闭 CHESS_CPP_SEARCH_QUALITY`);
}
const workerProtocol = /^serve reads tab-separated /m.test(engineHelp);
const hintMaxDepth = /--fixed-depth \(1\.\.64\)/.test(engineHelp) ? 64 : 0;
const bookAvailable = !!lookupBook && /\bbookcheck\b/.test(engineHelp);

function engineError(message, status = 503) {
  return Object.assign(new Error(message), {status});
}

async function modelVersion() {
  if (!modelArgs.length) return null;
  const st = await stat(modelArgs[1], {bigint:true});
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
}

function startWorker(version) {
  const child = spawn(exe, ['serve'], {windowsHide:true, stdio:['pipe','pipe','pipe'], env:engineEnv});
  const slot = {child, version, finish:null};
  searchWorkers.add(slot);
  log(`search worker started pid=${child.pid}`);
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
  child.once('error', err => discardWorker(slot, err));
  child.stdin.on('error', err => discardWorker(slot, err));
  child.once('close', (code, signal) => discardWorker(slot,
    engineError(`engine exited ${signal ?? code}${stderr ? ': '+stderr.trim() : ''}`)));
  const lines = createInterface({input:child.stdout, crlfDelay:Infinity});
  lines.on('line', line => slot.finish?.(null, line));
  return slot;
}

function discardWorker(slot, error) {
  if (!searchWorkers.delete(slot)) return;
  slot.child.kill();
  slot.finish?.(error);
}

async function searchEngine(args, id, signal) {
  const timeout = args.includes('--fixed-depth') ? 0 : Number(args[4]) + 2000;
  signal.throwIfAborted();
  // Older compatible executables only implement the one-shot command. The
  // line protocol also cannot represent a model path containing a tab/newline.
  if (!workerProtocol || args.some(arg => /[\t\r\n]/.test(arg))) {
    try {
      const {stdout} = await run(exe, args, {windowsHide:true, timeout, signal, maxBuffer:16384, env:engineEnv});
      return stdout.trim();
    } catch (err) {
      throw engineError(err.stderr?.trim() || err.message, err.code === 1 ? 400 : 503);
    }
  }
  const version = await modelVersion();
  signal.throwIfAborted();
  let slot = [...searchWorkers].find(worker => !worker.finish);
  if (slot && slot.version !== version) {
    discardWorker(slot);
    slot = null;
  }
  slot ??= startWorker(version);
  const line = await new Promise((resolve, reject) => {
    const cancel = () => discardWorker(slot, engineError('search cancelled'));
    const timer = timeout ? setTimeout(() => discardWorker(slot, engineError('engine timeout')), timeout) : undefined;
    signal.addEventListener('abort', cancel, {once:true});
    slot.finish = (error, reply) => {
      // Keep this worker reserved until its model version and response are checked.
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve(reply);
    };
    slot.child.stdin.write(id+'\t'+args.join('\t')+'\n');
  });
  try {
    if (version !== await modelVersion()) throw engineError('model changed during search');
    if (line.startsWith('error\t'+id+'\t')) {
      throw engineError(line.split('\t').slice(2).join('\t'), 400);
    }
    if (!searchResult.test(line)) throw engineError('无法解析 C++ 输出', 502);
    return line;
  } catch (err) {
    if (err.status !== 400) discardWorker(slot);
    throw err;
  } finally {
    slot.finish = null;
  }
}

function argsFor({ board, turn, timeMs = 5000, threads = 'auto', banned = [], history = [], reversible, quietPlies, ply, book, cloudBook, hintDepth, gameplaySearch, endgameHint, blindTest, tablebase }) {
  if (!Array.isArray(board) || board.length !== 10 || !board.every(row =>
    Array.isArray(row) && row.length === 9 && row.every(p => Number.isInteger(p) && p >= 0 && p <= 14))) throw Error('棋盘必须是 10×9 的棋子编码数组');
  if (!['red', 'black'].includes(turn)) throw Error('turn 必须是 red 或 black');
  if (book !== undefined && typeof book !== 'boolean') throw Error('book 须为布尔值');
  if (gameplaySearch !== undefined && typeof gameplaySearch !== 'boolean') throw Error('gameplaySearch 须为布尔值');
  if (cloudBook !== undefined && cloudBook !== 'opening' && cloudBook !== 'endgame') throw Error('cloudBook 须为 opening 或 endgame');
  if (ply !== undefined && (!Number.isSafeInteger(ply) || ply < 0)) throw Error('ply 须为非负整数');
  if (hintDepth !== undefined && (!Number.isInteger(hintDepth) || hintDepth < 1 || hintDepth > 64))
    throw Error('hintDepth 须为 1–64 的整数');
  if (!Number.isInteger(timeMs) || timeMs < 50 || timeMs > 60000 ||
      (threads !== 'auto' && (!Number.isInteger(threads) || threads < 1 || threads > 32))) throw Error('用时范围为 50–60000 ms，线程数为 auto 或 1–32');
  if (!Array.isArray(banned) || banned.length > 400 || !banned.every(m => Number.isInteger(m) && m >= 0 && m < 8100) ||
      !Array.isArray(history) || history.length > 128 || !history.every(h => typeof h === 'string' && /^[0-9a-f]{1,16}$/i.test(h))) throw Error('禁着或历史哈希无效');
  const workers = blindTest ? 1 : threads === 'auto' ? autoThreads : threads;
  const args = ['search', board.map(row => row.map(p => p.toString(16)).join('')).join('/'), turn,
    String(hintDepth ?? 32), hintDepth === undefined ? String(timeMs) : '0', String(workers)];
  if (hintDepth !== undefined) args.push('--fixed-depth');
  if (blindTest !== undefined && typeof blindTest !== 'boolean') throw Error('blindTest 须为布尔值');
  if (tablebase !== undefined && typeof tablebase !== 'boolean') throw Error('tablebase 须为布尔值');
  if (tablebase && (blindTest || hintDepth!==undefined)) throw Error('盲测与定深提示不能使用精确残局表');
  if (blindTest) {
    if (endgameHint !== undefined || book || cloudBook || hintDepth !== undefined) throw Error('盲测不能使用谱着、云库或提示');
    if (!engineHelp.includes('--fresh-table')) throw Error('请重新构建 C++ 引擎以支持无库测试');
    args.push('--no-root-graph','--no-exchange-probe','--fresh-table');
  }
  if (endgameHint !== undefined) {
    if (!Number.isInteger(endgameHint) || endgameHint < 0 || endgameHint >= 8100) throw Error('残局候选着无效');
    if (hintDepth === undefined && engineHelp.includes('--endgame-hint') && !banned.includes(endgameHint)) {
      const from = Math.floor(endgameHint/90), to = endgameHint%90;
      args.push('--endgame-hint', [from%9, Math.floor(from/9), to%9, Math.floor(to/9)].join(''));
    }
  }
  args.push(...ruleHistoryArgs(reversible, quietPlies));
  args.push(...modelArgs, ...qualityArgs);
  for (const key of banned) {
    const from = Math.floor(key/90), to = key%90;
    args.push('--ban', [from%9, Math.floor(from/9), to%9, Math.floor(to/9)].join(''));
  }
  for (const hash of history) args.push('--history', hash);
  return args;
}

const priority = new SearchPriority();
const {engineBuild,current} = await engineFingerprint([exe,weights,nnue],qualityArgs);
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
      res.setHeader('Vary','Origin');
    }
    if (req.url === '/health' && req.method === 'GET') return reply(200, {
      backgroundPriority:current() ? 1 : 0, engineBuild,
      engine:'chess-cpp', evaluator:nnue?'nnue':weights?'texel':'classical',
      searchQuality, tablebase:hasTables || hasGuardTables, teacherHints:teacherHints.size,
      model: nnue ? basename(nnue) : weights ? basename(weights) : null,
      rulesVersion:2, logical, autoThreads, pool, allocated, active, hintMaxDepth, chessdb:bookAvailable ? bookTransport : 'off',
    });
    if (req.url !== '/api/search') return reply(404, {error:'接口不存在'});
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers','Content-Type');
      return res.writeHead(204).end();
    }
    if (req.method !== 'POST') return reply(405, {error:'需要 POST'});
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415,{error:'需要 application/json'});
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 32768) return reply(413, {error:'请求过大'});
      chunks.push(chunk);
    }
    const input=JSON.parse(Buffer.concat(chunks).toString());
    const args=argsFor(input); // Reject invalid requests before preempting a search.
    const fixedDepth=input.hintDepth!==undefined;
    if (fixedDepth && !hintMaxDepth) return reply(503, {error:'当前引擎版本不支持固定深度提示'});
    const controller = new AbortController();
    const ticket = await priority.enter(req,controller);
    if (!ticket) return reply(429,{error:'PREEMPTED'});
    background = ticket.background;
    if (background && (!current() || (req.headers['x-xq-build'] && req.headers['x-xq-build'] !== engineBuild))) {
      ticket.release();
      return reply(409,{error:'BUILD_CHANGED'});
    }
    if (res.destroyed || active >= 2 || allocated >= pool) {
      ticket.release();
      return reply(429, {error:'引擎正忙，请稍后重试'});
    }
    // Allocate only after the preempted search has released its threads.
    const workers = Math.min(Number(args[5]),pool-allocated), id = ++sequence;
    args[5]=String(workers);
    if (!background) log(`#${id} start turn=${args[2]} ${fixedDepth ? 'hintDepth='+input.hintDepth : 'budgetMs='+args[4]} allocatedThreads=${workers}`);
    const closed = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', closed);
    active++; allocated+=workers;
    try {
      const suffix=input.reversible;
      const count=input.board.flat().filter(Boolean).length;
      const small=count<=4;
      const knownHistory = !!suffix || (!input.history?.length && !input.quietPlies);
      const budget = Number(args[4]);
      let bookElapsed = 0;
      let graphElapsed = 0;
      let teacherHint;
      // Only automatic play requests this. Verify the entire reversible line
      // before using the result, including the player to move at its origin.
      const tables=count<=5 ? hasTables && tableDir : count<=8 && hasGuardTables && guardDir;
      if (input.tablebase && tables && !input.banned?.length && knownHistory && (suffix || !input.ply)) {
        const {origin=args[1],first=input.turn,moves=[]}=suffix ?? {};
        const line=[args[1],Number(input.turn==='black'),origin,Number(first==='black'),moves.join('')||'-'].join(' ');
        const started=performance.now();
        const slice=Math.min(150,Math.ceil(budget/3));
        const candidate=count===5 && input.endgameHint===undefined && engineHelp.includes('--endgame-hint') && teacherHints.get(line);
        const msg=await graphQuery(tableExe,line+' prove'+(candidate?' hint='+candidate:''),slice,controller.signal,['probe',tables]);
        if (controller.signal.aborted) return;
        if (msg?.startsWith('error ')) return reply(400,{error:msg.slice(6)});
        const match=/^ok ([0-8]\d[0-8]\d) (-1|0|1) (\d+)$/.exec(msg);
        const proof=/^proof ([0-8]\d[0-8]\d) (-1|0|1) ([1-9]\d*)$/.exec(msg);
        bookElapsed=Math.ceil(performance.now()-started);
        if (match && Number(match[3])<=60) {
          const tablebase={outcome:Number(match[2]),distance:Number(match[3])||null};
          if (!background) log(`#${id} tablebase move=${match[1]} outcome=${tablebase.outcome} ms=${bookElapsed}`);
          return reply(200,{engine:'chess-cpp',move:match[1],tablebase,score:null,depth:0,nodes:0,threads:0,elapsedMs:bookElapsed});
        }
        if (proof && Number(proof[3])<=2048) {
          const tablebase={outcome:Number(proof[2]),distance:null,proofNodes:Number(proof[3])};
          if (!background) log(`#${id} tablebase verified move=${proof[1]} outcome=${tablebase.outcome} visited=${tablebase.proofNodes} ms=${bookElapsed}`);
          return reply(200,{engine:'chess-cpp',move:proof[1],tablebase,score:null,depth:0,nodes:tablebase.proofNodes,threads:1,elapsedMs:bookElapsed});
        }
        if (candidate && msg==='hint '+candidate) {
          teacherHint=candidate;
          args.push('--endgame-hint',candidate);
        }
        if (!input.gameplaySearch) args[4]=String(Math.max(1,budget-bookElapsed));
      }
      // Without a server override, only an explicit request for a phase enables network access.
      const bookRequested = !input.blindTest && input.book !== false && (input.cloudBook !== undefined || configuredBookTransport !== undefined);
      if (!fixedDepth && bookAvailable && !small && knownHistory && bookRequested) {
        const started = performance.now();
        const hit = await lookupBook({engine:exe, board:args[1], turn:input.turn, ply:input.ply, banned:input.banned,
          opening:input.cloudBook !== 'endgame', endgame:input.cloudBook !== 'opening',
          reversible:suffix ?? {origin:args[1], first:input.turn, moves:[]}, budget, signal:controller.signal});
        if (controller.signal.aborted) return;
        if (hit) {
          if (!background) log(`#${id} ${hit.book} move=${hit.move} ms=${hit.elapsedMs}`);
          return reply(200, {engine:'chess-cpp', ...hit, score:null, depth:0, nodes:0, threads:0});
        }
        bookElapsed += Math.floor(performance.now() - started);
        if (!input.gameplaySearch) args[4] = String(Math.max(1, budget-bookElapsed));
      }
      // Legacy hash-only history cannot reconstruct check/chase responsibility.
      if(!input.blindTest && !fixedDepth && small && knownHistory) {
        const {origin=args[1],first=input.turn,moves=[]}=suffix ?? {};
        const started=Date.now();
        const budget=Number(args[4]);
        const slice=Math.max(1,Math.floor(budget*0.70));
        const bans=args.flatMap((arg,i)=>arg==='--ban'?[args[i+1]]:[]);
        const line=[args[1],Number(input.turn==='black'),slice,origin,Number(first==='black'),moves.join('')||'-',...bans].join(' ');
        const msg=await graphQuery(join(dirname(exe),'chess-endgame'+(process.platform==='win32'?'.exe':'')),line,slice,controller.signal);
        if(controller.signal.aborted) return;
        if(msg?.startsWith('error ')) return reply(400,{error:msg.slice(6)});
        if(msg?.startsWith('ok ')) {
          const [,move,v,dt,,count,hit]=msg.split(' ');
          const distance=Number(dt), outcome=Math.sign(Number(v));
          const graph={distance:outcome?distance:null,positions:Number(count),cached:hit==='1'};
          const elapsedMs=Date.now()-started;
          if (!background) log(`#${id} graph move=${move} distance=${graph.distance} cached=${graph.cached} positions=${count} ms=${elapsedMs}`);
          return reply(200,{engine:'chess-cpp',move:move==='none'?null:move,score:outcome*(998999-Math.min(distance,95)),
            depth:0,nodes:0,elapsedMs,threads:1,graph});
        }
        graphElapsed=Date.now()-started;
        args[4]=String(Math.max(1,budget-graphElapsed));
        if (!background) log(`#${id} graph incomplete, searching with ${args[4]} ms remaining`);
      }
      const line = await searchEngine(args, id, controller.signal);
      if (controller.signal.aborted) return;
      if (!background) log(`#${id} done ${line}`);
      const m = searchResult.exec(line);
      if (!m) return reply(502, {error:'无法解析 C++ 输出'});
      if (fixedDepth && (m[7] === undefined || Number(m[3]) > input.hintDepth ||
          (Number(m[3]) < input.hintDepth && m[7] !== '1')))
        return reply(502, {error:'引擎未完成指定深度'});
      return reply(200, {engine:'chess-cpp', move:m[1]==='none'?null:m[1], score:Number(m[2]), depth:Number(m[3]),
        ...(teacherHint ? {teacherHint} : args.includes('--endgame-hint') ? {endgameHint:input.endgameHint} : {}),
        ...(input.blindTest ? {blindTest:true} : {}),
        nodes:Number(m[4]), elapsedMs:(input.gameplaySearch ? graphElapsed : bookElapsed)+Number(m[5]), threads:Number(m[6] ?? workers),
        ...(fixedDepth ? {hintDepth:input.hintDepth, proven:m[7]==='1'} : {})});
    } catch (err) {
      if (!background) log(`#${id} stop ${err.message}`);
      if (!controller.signal.aborted) reply(err.status ?? 503, {error:err.message});
    } finally {
      active--; allocated-=workers;
      res.off('close', closed);
      ticket.release();
      if (controller.signal.reason==='PREEMPTED' && !res.writableEnded) reply(429,{error:'PREEMPTED'});
    }
  } catch (err) { reply(400, {error:err.message}); }
}).listen(port, host, () => log(`chess-cpp HTTP http://${host}:${server.address().port} logical=${logical} autoThreads=${autoThreads} pool=${pool} log=${logPath}`));
