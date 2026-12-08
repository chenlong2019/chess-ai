import { execFile, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { drawReason, reversibleHistory } from '../src/xiangqi/engine/draw.js';
import { ruleHistoryArgs } from './cpp-rule-history.mjs';
import { advance, input, replay } from './strength-replay.mjs';
import { moveKey } from '../src/xiangqi/engine/repetition.js';

import { promisify } from 'node:util';
const run = promisify(execFile);
const [cpp, fairy, output, ...budgets] = process.argv.slice(2);
if (!output) throw Error('Usage: node scripts/match-fairy.mjs CPP FAIRY OUTPUT_DIRECTORY');
await mkdir(output); // Keep earlier tournaments intact.
const start = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';
function uci(code) {
  const [a,b,c,d] = [...code].map(Number);
  return String.fromCharCode(97+a)+(10-b)+String.fromCharCode(97+c)+(10-d);
}

async function match(ms, depth, color) {
  const id = `cpp-${ms}ms-${color}-fairy-d${depth}`;
  const sf = spawn(fairy, [], { windowsHide:true, stdio:['pipe','pipe','inherit'] });
  const lines = createInterface({input:sf.stdout})[Symbol.asyncIterator]();
  const send = cmd => sf.stdin.write(cmd+'\n');
  async function until(prefix) {
    for (;;) {
      const {value,done} = await lines.next();
      if (done) throw Error('Fairy exited before '+prefix);
      if (value.startsWith(prefix)) return value;
    }
  }
  const game = replay({start,board:start,history:[],red:true});
  const moves = [], timeline = [];
  let result, reason;
  try {
    send('uci');
    const engine = (await until('id name ')).slice(8);
    await until('uciok');
    send('setoption name UCI_Variant value xiangqi');
    send('setoption name Threads value 1');
    send('ucinewgame'); send('isready'); await until('readyok');
    while (!result) {
      const turn = game.red?'red':'black';
      const board = game.board.map(row=>row.map(n=>n.toString(16)).join('')).join('/');
      const state = input(game);
      const banned = new Set(state.banned);
      const legal = (await run(cpp,['legal',board,turn],{windowsHide:true})).stdout.trim().split(/\s+/)
        .filter(m=>m && !banned.has(moveKey(...[...m].map(Number))));
      if (!legal.length) { result=game.red?'0-1':'1-0'; reason='no legal move'; break; }
      reason = drawReason(game.board,turn,game.history) ?? (moves.length>=360?'360-ply cap':null);
      if (reason) { result='1/2-1/2'; break; }
      let code;
      if (turn===color) {
        const flags = state.history.slice(-128).flatMap(h=>['--history',h.toString(16)]);
        flags.push(...ruleHistoryArgs(reversibleHistory(game.board,turn,game.history)));
        for (const k of banned) {
          const from=Math.floor(k/90), to=k%90;
          flags.push('--ban',''+from%9+Math.floor(from/9)+to%9+Math.floor(to/9));
        }
        const tokens=(await run(cpp,['search',board,turn,'64',String(ms),'1',...flags],{windowsHide:true})).stdout.trim().split(/\s+/);
        code=tokens[1];
        timeline.push({ply:moves.length+1,depth:+tokens[5],nodes:+tokens[7],ms:+tokens[9]});
      } else {
        send('position startpos'+(moves.length?' moves '+moves.map(uci).join(' '):''));
        send('go depth '+depth+' searchmoves '+legal.map(uci).join(' '));
        const best=(await until('bestmove ')).split(' ')[1];
        code=legal.find(m=>uci(m)===best);
      }
      if (!legal.includes(code)) throw Error(id+' invalid move '+code+' ply '+moves.length);
      advance(game,code); moves.push(code);
    }
    const record={format:'xiangqi-record',version:1,cursor:0,turn:game.red?'red':'black',
      moves:moves.map((m,i)=>[i%2?'black':'red',...[...m].map(Number)]),
      match:{id,engine,cppColor:color,cppMs:ms,fairyDepth:depth,threads:1,result,reason,timeline}};
    await writeFile(join(output,id+'.json'),JSON.stringify(record,null,2));
    console.log(id,result,reason,moves.length);
  } finally { sf.kill(); }
}
const times = budgets.length ? budgets.map(Number) : [1000,5000];
if (!times.every(ms=>Number.isSafeInteger(ms) && ms>0)) throw Error("invalid move budget");
await Promise.all(times.flatMap(ms=>[4,9].flatMap(d=>['red','black'].map(c=>match(ms,d,c)))));
