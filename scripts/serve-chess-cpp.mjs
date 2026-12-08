import { graphQuery } from './endgame-worker.mjs';
import { ruleHistoryArgs } from './cpp-rule-history.mjs';
import { basename, dirname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { availableParallelism } from 'node:os';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exe = process.env.CHESS_CPP_EXE ?? fileURLToPath(new URL(
  '../modules/xiangqi-engine/build/release/chess-cpp' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
await access(exe);
const weights = process.env.CHESS_CPP_WEIGHTS ? resolve(process.env.CHESS_CPP_WEIGHTS) : null;
const nnue = process.env.CHESS_CPP_NNUE ? resolve(process.env.CHESS_CPP_NNUE) : null;
if (weights && nnue) throw Error('请只选择一种评估模型：CHESS_CPP_NNUE 或 CHESS_CPP_WEIGHTS');
const modelArgs = nnue ? ['--nnue', nnue] : weights ? ['--weights', weights] : [];
if (modelArgs.length) {
  try {
    await promisify(execFile)(exe, ['eval', 'start', 'red', ...modelArgs], {windowsHide:true, timeout:5000});
  } catch (error) {
    throw new Error(modelArgs[0] + ': ' + (error.stderr?.trim() || error.message));
  }
}
const host = process.env.CHESS_CPP_HOST ?? '0.0.0.0';
const port = Number(process.env.CHESS_CPP_PORT ?? 8787);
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

function argsFor({ board, turn, timeMs = 5000, threads = 'auto', banned = [], history = [], reversible, quietPlies }) {
  if (!Array.isArray(board) || board.length !== 10 || !board.every(row =>
    Array.isArray(row) && row.length === 9 && row.every(p => Number.isInteger(p) && p >= 0 && p <= 14))) throw Error('棋盘必须是 10×9 的棋子编码数组');
  if (!['red', 'black'].includes(turn)) throw Error('turn 必须是 red 或 black');
  if (!Number.isInteger(timeMs) || timeMs < 50 || timeMs > 60000 ||
      (threads !== 'auto' && (!Number.isInteger(threads) || threads < 1 || threads > 32))) throw Error('用时范围为 50–60000 ms，线程数为 auto 或 1–32');
  if (!Array.isArray(banned) || banned.length > 400 || !banned.every(m => Number.isInteger(m) && m >= 0 && m < 8100) ||
      !Array.isArray(history) || history.length > 128 || !history.every(h => typeof h === 'string' && /^[0-9a-f]{1,16}$/i.test(h))) throw Error('禁着或历史哈希无效');
  const workers = Math.min(threads === 'auto' ? autoThreads : threads, pool - allocated);
  const args = ['search', board.map(row => row.map(p => p.toString(16)).join('')).join('/'), turn, '32', String(timeMs), String(workers)];
  args.push(...ruleHistoryArgs(reversible, quietPlies));
  args.push(...modelArgs);
  for (const key of banned) {
    const from = Math.floor(key/90), to = key%90;
    args.push('--ban', [from%9, Math.floor(from/9), to%9, Math.floor(to/9)].join(''));
  }
  for (const hash of history) args.push('--history', hash);
  return args;
}

createServer(async (req, res) => {
  const reply = (status, data) => {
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
      engine:'chess-cpp', evaluator:nnue?'nnue':weights?'texel':'classical',
      model: nnue ? basename(nnue) : weights ? basename(weights) : null,
      rulesVersion:2, logical, autoThreads, pool, allocated, active,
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
    const args=argsFor(input);
    if (active >= 2 || allocated >= pool) return reply(429, {error:'引擎正忙，请稍后重试'});
    const workers = Number(args[5]), id = ++sequence;
    log(`#${id} start turn=${args[2]} budgetMs=${args[4]} allocatedThreads=${workers}`);
    const suffix=input.reversible;
    const small=input.board.flat().filter(Boolean).length<=4;
    // Legacy hash-only history cannot reconstruct check/chase responsibility.
    if(small && (suffix || (!input.history?.length && !input.quietPlies))) {
      const {origin=args[1],first=input.turn,moves=[]}=suffix ?? {};
      const controller=new AbortController();
      const closed=()=>{if(!res.writableEnded) controller.abort();};
      res.on('close',closed);
      const started=Date.now();
      const budget=Number(args[4]);
      const slice=Math.max(1,Math.floor(budget*0.70));
      const bans=args.flatMap((arg,i)=>arg==='--ban'?[args[i+1]]:[]);
      let msg;
      active++; allocated+=workers;
      try {
        const line=[args[1],Number(input.turn==='black'),slice,origin,Number(first==='black'),moves.join('')||'-',...bans].join(' ');
        msg=await graphQuery(join(dirname(exe),'chess-endgame'+(process.platform==='win32'?'.exe':'')),line,slice,controller.signal);
      } finally {active--; allocated-=workers; res.off('close',closed);}
      if(controller.signal.aborted) return;
      if(msg?.startsWith('error ')) return reply(400,{error:msg.slice(6)});
      if(msg?.startsWith('ok ')) {
        const [,move,v,dt,,count,hit]=msg.split(' ');
        const distance=Number(dt), outcome=Math.sign(Number(v));
        const graph={distance:outcome?distance:null,positions:Number(count),cached:hit==='1'};
        const elapsedMs=Date.now()-started;
        log(`#${id} graph move=${move} distance=${graph.distance} cached=${graph.cached} positions=${count} ms=${elapsedMs}`);
        return reply(200,{engine:'chess-cpp',move:move==='none'?null:move,score:outcome*(998999-Math.min(distance,95)),
          depth:0,nodes:0,elapsedMs,threads:1,graph});
      }
      args[4]=String(Math.max(1,budget-(Date.now()-started)));
      log(`#${id} graph incomplete, searching with ${args[4]} ms remaining`);
    }
    // This service owns four-piece solving and its deadline. Older CLI builds
    // ignore the environment flag when the service falls back to alpha-beta.
    const child = execFile(exe, args, {windowsHide:true, timeout:Number(args[4])+2000, maxBuffer:16384,
      env:{...process.env, CHESS_CPP_SKIP_ROOT_GRAPH:'1'}}, (err, stdout, stderr) => {
      active--;
      allocated -= workers;
      log(`#${id} ${err ? 'stop '+(err.signal || err.code) : 'done'} ${stdout.trim()} ${stderr.trim()}`.trimEnd());
      if (err) return reply(err.code === 1 ? 400 : 503, {error:stderr.trim() || 'C++ 引擎执行失败'});
      const m = /^bestmove (none|[0-8][0-9][0-8][0-9]) score (-?\d+) depth (\d+) nodes (\d+) ms (\d+)(?: threads (\d+))?$/.exec(stdout.trim());
      if (!m) return reply(502, {error:'无法解析 C++ 输出'});
      reply(200, {engine:'chess-cpp', move:m[1]==='none'?null:m[1], score:Number(m[2]), depth:Number(m[3]),
        nodes:Number(m[4]), elapsedMs:Number(m[5]), threads:Number(m[6] ?? workers)});
    });
    active++;
    allocated += workers;
    res.on('close', () => { if (!res.writableEnded) child.kill(); });
  } catch (err) { reply(400, {error:err.message}); }
}).listen(port, host, () => log(`chess-cpp HTTP http://${host}:${port} logical=${logical} autoThreads=${autoThreads} pool=${pool} log=${logPath}`));
