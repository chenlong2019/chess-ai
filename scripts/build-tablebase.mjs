// Compile the small offline pack and, optionally, larger local service tables.
// The engine independently checks every legal successor before publishing a class.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { deflateRawSync } from 'node:zlib';
import { blockSize, loadTable } from './tablebase-format.mjs';

const {values} = parseArgs({options:{dir:{type:'string'}, out:{type:'string'}, all:{type:'boolean'},
  'horse-guards':{type:'boolean'}, class:{type:'string',multiple:true}, verify:{type:'boolean'}, reuse:{type:'boolean'}, jobs:{type:'string'},
  'proof-workers':{type:'string'},upgrade:{type:'boolean'}}});
const guards=values['horse-guards'];
if (guards && (values.all || values.class || values.upgrade)) throw Error('--horse-guards 单独构建单马带仕相扩展包');
const jobs=Number(values.jobs??'1');
const workers=Number(values['proof-workers']??'1');
if (!Number.isInteger(jobs) || jobs<1 || jobs>8) throw Error('--jobs 应为 1 到 8 之间的整数');
if (!Number.isInteger(workers) || workers<1 || workers>8) throw Error('--proof-workers 应为 1 到 8 之间的整数');
if ([values.reuse,values.verify,values.upgrade].filter(Boolean).length>1) throw Error('--reuse、--verify、--upgrade 请只选其一');
const root = fileURLToPath(new URL('../modules/xiangqi-engine/build/',import.meta.url));
const exe = process.env.CHESS_TABLEBASE_EXE ?? resolve(root,'release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
const dir = resolve(values.dir ?? (guards ? process.env.CHESS_GUARD_TABLEBASE_DIR : process.env.CHESS_TABLEBASE_DIR) ??
  resolve(root,guards?'tb-horse-guards':'tablebases'));
const data = fileURLToPath(new URL('../src/xiangqi/endgame/',import.meta.url));
const output = resolve(values.out ?? resolve(data,guards?'tablebase-horse-guards.json':'tablebase-data.json'));
if (!existsSync(exe)) throw Error('请先运行 npm run engine:build');
const catalog = (...args) => execFileSync(exe,['list',...args],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/).map(row=>{
  const [name,id,pieces,slots] = row.split(' ');
  return {name,id:+id,pieces:+pieces,slots:+slots};
});
const list=catalog();
// The base pack already ships these capture leaves. Rebuild and compare them
// so the separate horse pack never depends on an unverified local table.
const dependencies=new Set(['KK','EE-','EA-','AA-','HEE-','HEA-','HAA-','EE-A','EA-A','AA-A','EEA-','EAA-']);
const core=guards?JSON.parse(readFileSync(resolve(data,'tablebase-data.json'))):undefined;
if (guards) {
  const extra=catalog('--horse-guards');
  if (extra.length!==13 || extra.some(t=>t.pieces<6 || t.pieces>8)) throw Error('请重新构建 chess-tablebase');
  list.push(...extra);
}
const requested = new Set(values.class);
for (const name of requested) if (!list.some(item=>item.name===name)) throw Error('未知的子力组合 '+name);
// Include the smaller five-piece classes and common endings seen in game replays.
const mobile = list.filter(t=>guards ? t.pieces>5 : t.pieces<=4 || t.slots<=500000 || ['RA-R','RE-R','RC-A','HAC-'].includes(t.name));
const targets = list.filter(t=>values.all || mobile.includes(t) || requested.has(t.name) || (guards && dependencies.has(t.name)));
const pack = {version:2,blockSize,tables:{}};
const verified = new Map();

function compress(row) {
  const {id,slots,checksum}=row;
  const blocks=[],boundBlocks=[];
  loadTable(dir,row,(chunk,expected)=>{
    const original=deflateRawSync(chunk,{level:9});
    // Separate the nine files and both turns of the opposing rook before
    // compression. Always hash the original slots, never the permuted stream.
    if ((id&15)===1) {
      const reordered=Buffer.allocUnsafe(chunk.length);
      let k=0;
      for(let i=0;i<18;i++) for(let j=i;j<chunk.length;j+=18) reordered[k++]=chunk[j];
      const alt=deflateRawSync(reordered,{level:9});
      if (alt.length+12<original.length) {blocks.push([expected,alt.toString('base64'),18]);return;}
    }
    blocks.push([expected,original.toString('base64')]);
  },(chunk,expected)=>{
    boundBlocks.push([expected,deflateRawSync(chunk,{level:9}).toString('base64')]);
  });
  return {slots,checksum,blocks,...(boundBlocks.length?{bounds:{slots,checksum:row.rankChecksum,blocks:boundBlocks}}:{})};
}
function writeJSON(file,data) {
  mkdirSync(dirname(file),{recursive:true});
  const text=JSON.stringify(data)+'\n';
  writeFileSync(file+'.tmp',text);
  renameSync(file+'.tmp',file);
  return Buffer.byteLength(text);
}
const active=new Set();
async function generate(group,op) {
  if (!group.length) return;
  const args=workers>1?['--proof-workers',String(workers)]:[];
  const child=spawn(exe,[op,dir,...args,...group.map(t=>t.name)],
    {windowsHide:true,stdio:['ignore','pipe','inherit']});
  active.add(child);
  const done=new Promise(resolve=>{
    child.once('error',err=>resolve(err.message));
    child.once('close',code=>resolve(code===0?null:'生成或验证失败，退出码 '+code));
  });
  try {
    let index=0;
    for await (const line of createInterface({input:child.stdout})) {
      const row=JSON.parse(line);
      const target=group[index++];
      if (!target || target.id!==row.id || target.name!==row.name || target.slots!==row.slots ||
        target.pieces!==row.pieces || row.valid!==row.wins+row.losses+row.draws+row.pending ||
        ((target.pieces<=4 || guards) && row.pending)) throw Error('残局表不完整 '+row.name);
      if (guards && row.pieces<=5 && core.tables[row.id]?.checksum!==row.checksum)
        throw Error('扩展包所需子表与内置表不符 '+row.name);
      verified.set(target,row);
      if (mobile.includes(target)) pack.tables[row.id]=compress(row);
      console.log(`[${verified.size}/${targets.length}] ${op} ${row.name}  已证 ${row.valid-row.pending}/${row.valid}  ${row.ms} ms`);
    }
    const error=await done;
    if (error || index!==group.length) throw Error(`${group[index]?.name??op} ${error ?? '缺少子力组合'}`);
  } catch (error) {child.kill();throw error;}
  finally {active.delete(child);}
}
// Only captures cross material classes. Complete each smaller tier before
// launching independent five-man jobs. Reuse still checks the entire file,
// including the forward proof, not just the presence of its header.
function action(item) {
  if (values.upgrade) return item.pieces===5?'upgrade':'verify';
  return values.verify || (values.reuse && existsSync(resolve(dir,item.name+'.xqt'))) ? 'verify' : 'build';
}
async function batches(group) {
  for (let i=0;i<group.length;) {
    const op=action(group[i]);
    let end=i+1;
    while (end<group.length && action(group[end])===op) end++;
    await generate(group.slice(i,end),op);
    i=end;
  }
}
await batches(targets.filter(t=>t.pieces<=4));
const queue=targets.filter(t=>t.pieces===5);
if (jobs===1) await batches(queue);
else {
  // Prefer large classes first to avoid leaving one large job at the end.
  // Batch small classes to amortise process startup and subtable I/O.
  const big=queue.filter(t=>t.slots>500000).sort((a,b)=>b.slots-a.slots);
  const small=queue.filter(t=>t.slots<=500000);
  let failed=false;
  async function worker() {
    try {
      while (!failed && big.length) {
        const item=big.shift();
        await generate([item],action(item));
      }
      if (!failed && small.length) await batches(small.splice(0));
    } catch (error) {
      failed=true;
      for (const process of active) process.kill();
      throw error;
    }
  }
  await Promise.all(Array.from({length:jobs},worker));
}
if (guards) for (let men=6;men<=8;men++) await batches(targets.filter(t=>t.pieces===men));
const rows=targets.map(t=>verified.get(t));
if (verified.size!==targets.length || rows.includes(undefined)) throw Error('缺少子力组合');
const bytes=writeJSON(output,pack);
const report=resolve(dir,guards?'report-horse-guards.json':'report.json');
writeJSON(report,{version:2,blockSize,bytes,offline:mobile.map(t=>t.name),tables:rows});
const summary=guards?`单马带仕相扩展包 ${mobile.length} 种组合`:`内置 ${mobile.length-1} 种三至五子组合`;
console.log(`${summary}，${bytes} 字节。完整记录见 ${report}`);
