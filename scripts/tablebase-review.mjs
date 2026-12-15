// Offline proof numbers guide the C++ search only. Reconstruct the winning
// strategy with JS move generation and adjudication before publishing a label.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { drawReason } from '../src/xiangqi/engine/draw.js';
import { moveKey, NON_CAPTURE_LIMIT, repetitionBans } from '../src/xiangqi/engine/repetition.js';
import { opposite, readBoard } from '../src/xiangqi/endgame/library.ts';
import { orderedTableMoves, tableIndex } from '../src/xiangqi/endgame/tablebase.ts';
import { loadTable } from './tablebase-format.mjs';

const resolver=registerHooks({resolve(specifier,ctx,next){
  if (specifier.startsWith('.') && ctx.parentURL) for (const ext of ['.ts','.js']) {
    if (existsSync(new URL(specifier+ext,ctx.parentURL))) return next(specifier+ext,ctx);
  }
  return next(specifier,ctx);
}});
const {advanceBoard}=await import('../src/xiangqi/studyInput.ts');
const {decodeSetup,validateSetup,encode}=await import('../src/xiangqi/setup.ts');
resolver.deregister();

const moveCode=({x,y,u,v})=>`${x}${y}${u}${v}`;
function advance(pos,{x,y,u,v}) {
  const {pieces,snapshot}=advanceBoard(pos,{col:x,row:y},{col:u,row:v});
  return {pieces,turn:opposite(pos.turn),board:snapshot.after,snapshot};
}

export function verifyStrategy(request,reply,read,limit) {
  const match=/^win ([0-8]\d[0-8]\d) (-?1) (\d+) ([0-9.*]+)$/.exec(reply);
  assert.ok(match,`无效的证明格式 ${request}`);
  const [,best,score,size,trace]=match;
  assert.ok(+size>0 && +size<=limit);
  const [board,side,origin,first,move,...extra]=request.split(' ');
  assert.ok(!extra.length && /^[01]$/.test(side) && /^[01]$/.test(first));
  const turn=first==='0'?'red':'black',pieces=decodeSetup(origin),line=[];
  validateSetup(pieces,turn);
  let root={board:encode(pieces),pieces,turn};
  if (move!=='-') {
    const step=orderedTableMoves(root.board,turn,tableIndex(root.board,turn)).find(m=>moveCode(m)===move);
    assert.ok(step && !root.board[step.v][step.u],'题图只能带一手未吃子的历史');
    root=advance(root,step);
    line.push(root.snapshot);
  }
  assert.deepEqual(root.board,readBoard(board));
  assert.equal(root.turn,side==='0'?'red':'black');
  const winner=score==='1'?root.turn:opposite(root.turn);
  const seen=new Set();
  const key=(board,turn)=>turn+board.map(rank=>String.fromCharCode(...rank)).join('');
  if (move!=='-') seen.add(key(line[0].before,turn));
  let cursor=0,checked=0,maxPly=0;
  function visit(pos,capture=false,minimum=Infinity) {
    assert.ok(++checked<=+size && cursor<trace.length,'证明缺少应手');
    maxPly=Math.max(maxPly,line.length);
    const {board,turn,pieces}=pos;
    const index=tableIndex(board,turn);
    assert.ok(index);
    const v=read(index,board,turn),ours=turn===winner,token=trace[cursor];
    assert.ok(v,'不能使用缺失或非法槽');
    if (capture) {
      // The captured class has a new clock and no repetition history.
      assert.equal(token,'.');cursor++;
      assert.ok(v<122 || (v>=170 && v<250));
      assert.equal(v<122?v>61:v<210,ours,'吃子后的胜负不符');
      return;
    }
    if (v===1) {
      assert.equal(token,'.');cursor++;
      assert.ok(!ours && !orderedTableMoves(board,turn,index).length);
      return;
    }
    assert.ok(!drawReason(board,turn,line),'证明穿过已判和局面');
    const diagram=key(board,turn),repeat=seen.has(diagram);
    const distance=v<122?(v>61?v-61:v-1):Infinity;
    if (repeat) minimum=Math.min(minimum,distance);
    const bans=repetitionBans(line,pieces,board,turn);
    if (token==='.') {
      // Every subsequent quiet move strictly decreases distance. Check for
      // smaller doubled ranks against actual diagrams, including the prefix.
      cursor++;
      assert.ok(pos!==root && v<122,'不能用干净起点的特殊证明提前终止');
      assert.equal(v>61,ours,'转换胜负不符');
      assert.ok(!bans.size && distance<=minimum,'转换可能碰到重复禁着');
      assert.ok(line.length+distance<=NON_CAPTURE_LIMIT,'转换超过限着');
      return;
    }
    if (!repeat) seen.add(diagram);
    const moves=orderedTableMoves(board,turn,index).filter(({x,y,u,v})=>!bans.has(moveKey(x,y,u,v)));
    if (pos===root) assert.ok(moves.some(m=>moveCode(m)===best),'根着不合法');
    function follow(step) {
      const child=advance(pos,step);
      line.push(child.snapshot);
      visit(child,!!board[step.v][step.u],minimum);
      line.pop();
    }
    if (ours) {
      const code=trace.slice(cursor,cursor+4);cursor+=4;
      if (pos===root) assert.equal(code,best);
      const chosen=moves.find(m=>moveCode(m)===code);
      assert.ok(chosen,'证明中的进攻着不合法');
      follow(chosen);
    } else {
      assert.equal(token,'*','必须检查全部合法应手');cursor++;
      for (const step of moves) follow(step);
    }
    if (!repeat) seen.delete(diagram);
  }
  visit(root);
  assert.equal(cursor,trace.length,'证明包含多余应手');
  return {best,outcome:+score,nodes:+size,checked,maxPly};
}

export function createReviewer(exe,dir,limit,cache) {
  const list=execFileSync(exe,['list'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
  const catalog=new Map(list.map(s=>{
    const [name,id,pieces,slots]=s.split(' ');
    return [+id,{name,id:+id,pieces:+pieces,slots:+slots}];
  }));
  const small=new Map();
  let active,large;
  function read({id,offset,slots}) {
    const row=catalog.get(id);
    assert.equal(row.slots,slots);
    if (row.pieces===5) {
      if (active!==id) {large=loadTable(dir,row);active=id;}
      return large.at(offset);
    }
    if (!small.has(id)) small.set(id,loadTable(dir,row));
    return small.get(id).at(offset);
  }
  // Checkpoints hold a strategy or a failed attempt, never a trusted WDL.
  // Bind them to the executable, node cap, current class and all smaller
  // tables. Re-check the full strategy even when recovered from disk.
  const fingerprint=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
  const context=createHash('sha256').update(fingerprint(exe)).update(String(limit));
  for (const row of catalog.values()) if (row.pieces<5) {
    const path=resolve(dir,row.name+'.xqt');
    context.update(row.name).update(existsSync(path)?fingerprint(path):'-');
  }
  const generation=context.digest('hex');
  const stats={attempted:0,reused:0,proved:0,checked:0,longest:0};
  function review(lines,replies,requireComplete=[]) {
    const groups=new Map();
    for (const [i,line] of lines.entries()) {
      if (replies[i]) continue;
      const [diagram,side]=line.split(' ');
      const {id}=tableIndex(readBoard(diagram),side==='0'?'red':'black');
      const row=catalog.get(id);
      if (row.pieces!==5 || !existsSync(resolve(dir,row.name+'.xqt'))) continue;
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(i);
    }
    for (const [id,indices] of groups) {
      const group=catalog.get(id);
      const ranks=resolve(dir,group.name+'.xqr');
      const source=fingerprint(resolve(dir,group.name+'.xqt'))+(existsSync(ranks)?'-'+fingerprint(ranks):'');
      const folder=resolve(cache,generation,group.name+'-'+source);
      mkdirSync(folder,{recursive:true});
      // An intermediate drill is useful only when every move can be graded.
      // Try one outstanding option per drill per round. Original diagrams
      // retain partial labels, so always attempt their remaining moves.
      const pending=new Map();
      for (const k of indices) {
        const question=requireComplete[k]??k;
        if (!pending.has(question)) pending.set(question,[]);
        pending.get(question).push(k);
      }
      let done=0;
      while (pending.size) {
        const questions=[...pending.keys()].slice(0,8);
        const batch=questions.map(key=>pending.get(key).shift());
        const work=batch.map(k=>{
          const key=lines[k];
          const file=resolve(folder,createHash('sha256').update(key).digest('hex')+'.json');
          if (!existsSync(file)) return {key,file};
          const entry=JSON.parse(readFileSync(file));
          assert.equal(entry.key,key);
          assert.equal(typeof entry.text,'string');
          stats.reused++;
          return {key,file,text:entry.text};
        });
        const fresh=work.filter(row=>row.text===undefined);
        if (fresh.length) {
          const output=execFileSync(exe,['review',dir,String(limit)],{windowsHide:true,encoding:'utf8',maxBuffer:64*1024*1024,
            input:fresh.map(r=>r.key).join('\n')+'\n'}).trim().split(/\r?\n/);
          assert.equal(output.length,fresh.length);
          for (const [i,text] of output.entries()) fresh[i].text=text;
        }
        for (const [j,{text,file,key:request}] of work.entries()) {
          const result=text==='miss'?null:verifyStrategy(request,text,read,limit);
          if (!existsSync(file)) {
            const tmp=file+`.${process.pid}.tmp`;
            writeFileSync(tmp,JSON.stringify({key:request,text})+'\n',{flag:'wx'});
            renameSync(tmp,file);
          }
          stats.attempted++;
          const key=questions[j];
          done++;
          if (text==='miss' || !pending.get(key).length) {
            done+=pending.get(key).length;
            pending.delete(key);
          }
          if (!result) continue;
          const k=batch[j];
          stats.checked+=result.checked;stats.longest=Math.max(stats.longest,result.maxPly);stats.proved++;
          replies[k]={best:result.best,outcome:result.outcome};
        }
        console.log(`${catalog.get(id).name} ${done}/${indices.length}，累计确认 ${stats.proved}/${stats.attempted}`);
      }
    }
  }
  return {review,stats};
}
