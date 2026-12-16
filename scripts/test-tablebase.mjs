import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js';
import { drawReason, reversibleHistory } from '../src/xiangqi/engine/draw.js';
import { moveKey, repetitionBans } from '../src/xiangqi/engine/repetition.js';
import { afterMove, indexStudies, opposite, orient, readBoard } from '../src/xiangqi/endgame/library.ts';
import { createTablebase, hasSafety, supportsTablebase, tableIndex } from '../src/xiangqi/endgame/tablebase.ts';
import library from '../src/xiangqi/endgame/positions.json' with {type:'json'};
import pack from '../src/xiangqi/endgame/tablebase-data.json' with {type:'json'};
import supplement from '../src/xiangqi/endgame/tablebase-studies.json' with {type:'json'};
import guards from '../src/xiangqi/endgame/tablebase-horse-guards.json' with {type:'json'};
import { clock, horse } from './fixtures/tablebase-history.mjs';
import { verifyStrategy } from './tablebase-review.mjs';

// Run the same lazy JSON imports used by the app with Node's module loader.
const builtin=new URL('../src/xiangqi/endgame/builtin.ts',import.meta.url).href;
const loader=registerHooks({resolve(specifier,ctx,next){
  if (ctx.parentURL===builtin && specifier.endsWith('.json')) return {...next(specifier,ctx),importAttributes:{type:'json'}};
  if (specifier.startsWith('.') && ctx.parentURL) for (const ext of ['.ts','.js']) {
    if (existsSync(new URL(specifier+ext,ctx.parentURL))) return next(specifier+ext,ctx);
  }
  return next(specifier,ctx);
},load(url,ctx,next){
  const mod=next(url,ctx);
  if (url!==builtin) return mod;
  const preamble="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);";
  return {...mod,source:preamble+'\n'+Buffer.from(mod.source).toString()};
}});
const {localTablebase,localEndgame}=await import(builtin);
const {advanceBoard,legalTargetsFor}=await import('../src/xiangqi/studyInput.ts');
const {decodeSetup,encode,validateSetup}=await import('../src/xiangqi/setup.ts');
const {proveTableMove}=await import('../src/xiangqi/endgame/ruleProof.ts');
loader.deregister();

const tb=createTablebase(pack,supplement);
// A four-piece-only installation. Do not consult any dense or sparse five-man page.
const smaller=createTablebase({...pack,tables:Object.fromEntries(Object.entries(pack.tables)
  .filter(([id])=>Number(id).toString(16).replace(/0$/,'').length<=2))});
const example='000000000/000000000/0000c0000/000000000/000000a00/000000000/000000000/000002000/000500000/000000000';
const cannon='0000c0000/000000000/600000000/000000000/000000000/000000000/000000000/000000000/000500000/000000000';
const ruleWin='0000c0000/000000000/100000000/000000000/000000000/000000000/009000000/000000000/000500000/000000000';
const ruleLoss='0000c0000/000000000/100000000/000000000/000000000/000000000/000000000/000000000/090500000/000000000';
const five='0000c0000/0000b0000/000000000/000070000/000000000/000000000/000000000/000000000/000040000/000050000';
const pending='0008c0000/000000000/100000000/000000000/000000000/000000000/000000000/000400000/000500000/000000000';
const codeKey=code=>moveKey(...Array.from(code,Number));
function replay(setup,turn,sequence) {
  const history=[];
  let pieces=decodeSetup(setup);
  for (const code of sequence.match(/.{4}/g)??[]) {
    const [x,y,u,v]=Array.from(code,Number);
    assert.ok(canMove(encode(pieces).reverse(),9-y,x,9-v,u));
    const step=advanceBoard({pieces,turn},{row:y,col:x},{row:v,col:u});
    history.push(step.snapshot);
    pieces=step.pieces;
    turn=opposite(turn);
  }
  const board=encode(pieces);
  const bans=[...repetitionBans(history,pieces,board,turn).keys()];
  return {board,turn,history,bans,hit:tb.probe(board,turn,history,bans)};
}

test('offline pack verifies every block and covers all three and four piece classes',()=>{
  assert.ok(tb.verify()>2400);
  const types=[1,2,3,4,6,7];
  assert.ok(pack.tables[0]);
  for(const a of types) {
    assert.ok(pack.tables[16*a]);
    for (const b of types) if(a<=b) {
      assert.ok(pack.tables[16*a+b]);
      assert.ok(pack.tables[256*a+16*b]);
    }
  }
  assert.ok(Object.keys(pack.tables).length>=101);
  assert.ok(Object.keys(supplement.tables).length>=34);
  assert.ok(Object.values(pack.tables).some(t=>t.blocks.some(b=>b[2]===18)));
});

test('a unilateral guarantee at a fresh start or its first child never masquerades as a draw',()=>{
  for (const v of [0,250,251,254,255]) assert.ok(!hasSafety(v,true) && !hasSafety(v,false));
  for (const v of [122,169]) assert.ok(hasSafety(v,true) && hasSafety(v,false));
  for (const v of [170,209,252]) assert.ok(hasSafety(v,true) && !hasSafety(v,false));
  for (const v of [210,249,253]) assert.ok(!hasSafety(v,true) && hasSafety(v,false));
  const {setup,turn}=library.studies.find(p=>p.number===281);
  for (const swap of [false,true]) for (const mirror of [false,true]) {
    const view=orient(setup,turn,mirror,swap), side=swap?'black':'red';
    const root=readBoard(view.id.slice(1));
    assert.ok(hasSafety(tb.readSlot(root,side),true));
    assert.equal(tb.probe(root,side),undefined);
    for (const code of ['1545','1555']) {
      const child=readBoard(afterMove(view.id.slice(1),view.move(code)));
      const value=tb.readSlot(child,opposite(side));
      assert.ok(hasSafety(value,false) && !hasSafety(value,true));
      assert.equal(tb.probe(child,opposite(side)),undefined);
    }
  }
});

test('damaged sparse pages, skipped slots and wrong dense permutations cannot assert a result',()=>{
  const [id,table]=Object.entries(supplement.tables).find(([,t])=>t.blocks.length>1);
  const [last,count,checksum,text]=table.blocks[0];
  for (const first of [[last+1,count,checksum,text],[last,count,checksum^1,text],[last,count-1,checksum,text]]) {
    const broken={version:2,tables:{[id]:{...table,blocks:[first,...table.blocks.slice(1)]}}};
    assert.throws(()=>createTablebase({version:2,blockSize:16384,tables:{}},broken).verify());
  }
  const [denseId,dense]=Object.entries(pack.tables).find(([,t])=>t.blocks.some(b=>b[2]===18));
  const blocks=dense.blocks.map(([hash,data,stride])=>stride?[hash,data,99]:[hash,data]);
  assert.throws(()=>createTablebase({...pack,tables:{[denseId]:{...dense,blocks}}}).verify());
  const studiesOnly=createTablebase({...pack,tables:{}},supplement);
  assert.equal(studiesOnly.probe(readBoard(cannon),'red'),undefined);
});

test('material, winner and witness survive a mirror and a colour exchange',()=>{
  for(const [setup,side,code,outcome,distance] of [[example,'red','5745',1,15],[horse,'black','4140',-1,26],
    [cannon,'red','0200',0,null],[ruleWin,'red','3837',1,null],[ruleLoss,'black','1826',-1,null],
    [five,'red','4342',1,19]]) {
    const root=tableIndex(readBoard(setup),side);
    for (const mirror of [false,true]) for(const swap of [false,true]) {
      const {id,move}=orient(setup,side,mirror,swap);
      const board=readBoard(id.slice(1)), turn=id[0]==='r'?'red':'black';
      const index=tableIndex(board,turn);
      assert.equal(index.id,root.id);
      // With both generals on the central file both reflections are retained.
      if(!mirror || index.mirror!==root.mirror) assert.equal(index.offset,root.offset);
      const hit=tb.probe(board,turn);
      assert.equal(hit?.outcome,outcome,id);
      assert.equal(hit.distance,distance);
      if(!mirror || index.mirror!==root.mirror) assert.equal(hit.code,move(code));
      assert.equal(hit.key,codeKey(hit.code));
    }
  }
});

const guardedHorse=horse.slice(0,-19)+'000040000/003504300';
const guardStore=createTablebase(pack,undefined,()=>guards);

test('the horse extension loads on demand and fails closed on a corrupt or unrelated diagram',()=>{
  let loads=0;
  const store=createTablebase(pack,undefined,()=>{loads++;return guards;});
  const board=readBoard(guardedHorse);
  const root=tableIndex(board,'red');
  assert.equal(root.id,0x233444);
  assert.equal(root.slots,90*90*21*10*5);
  assert.equal(tb.probe(board,'red'),undefined);
  assert.equal(store.probe(readBoard(horse),'red').distance,25);
  for (const bad of [guardedHorse.replace('020/','010/'),guardedHorse.replace('00b000','00a000'),
    guardedHorse.replace('003504300','003504200'),guardedHorse.replace('003504300','030504300'),
    guardedHorse.replace('000040000','000440000'),guardedHorse.replace('000000020','000402020'),
    horse.slice(0,-29)+'000400020/000040000/000504000',
    // Two red extras vs two black extras must not alias HEA-A.
    horse.replace(/^000000000/,'000b00000').replace('000500000','003500000')]) {
    const b=readBoard(bad);
    assert.equal(supportsTablebase(b,'red'),false,bad);
    assert.equal(store.probe(b,'red'),undefined,bad);
  }
  assert.equal(loads,0);
  assert.equal(store.probe(board,'red').distance,27);
  assert.equal(store.probe(board,'black').distance,30);
  assert.equal(loads,1);
  assert.equal(Object.keys(guards.tables).length,13);
  assert.equal(store.verify(),createTablebase(pack).verify()+createTablebase(guards).verify());
  const table=guards.tables[root.id];
  const blocks=table.blocks.map(([hash,text])=>[hash^1,text]);
  for (const data of [{...guards,version:1},{...guards,tables:{[root.id]:{...table,blocks}}}]) {
    const broken=createTablebase(pack,undefined,()=>data);
    assert.equal(broken.probe(board,'red'),undefined);
    assert.equal(broken.readSlot(board,'black'),0);
    assert.throws(()=>broken.verify());
    assert.equal(broken.probe(readBoard(horse),'red').distance,25);
  }
});

test('a horse with every combination of home defenders converts through capture and mate with live history',t=>{
  const tails=['000000000/000500000','000000000/000504000','000000000/003500000',
    '000000000/003504000','000000000/003500300','000040000/000504000',
    '000000000/003504300','000040000/003504000','000040000/003504300'];
  const requests=[],answers=[];
  let games=0,plies=0;
  const dir=resolve(process.env.CHESS_GUARD_TABLEBASE_DIR??'modules/xiangqi-engine/build/tb-horse-guards');
  const exe=process.env.CHESS_TABLEBASE_EXE??resolve('modules/xiangqi-engine/build/release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
  for (const tail of tails) for (const first of ['red','black']) for (const swap of [false,true]) for (const mirror of [false,true]) {
    const origin=horse.slice(0,-19)+tail;
    const extended=tableIndex(readBoard(origin),first).extended;
    const view=orient(origin,first,mirror,swap);
    const winner=swap?'black':'red';
    let setup=view.id.slice(1),turn=view.id[0]==='r'?'red':'black',pieces=decodeSetup(setup);
    const history=[],seen=new Set();
    let expected,conversion=0;
    for (;;) {
      const board=encode(pieces),bans=repetitionBans(history,pieces,board,turn);
      validateSetup(pieces,turn);
      assert.equal(drawReason(board,turn,history),null);
      assert.equal(bans.size,0);
      const hit=localEndgame(board,turn,history,[]);
      if (!hit) {
        assert.equal(expected,0,setup);
        assert.equal(turn,opposite(winner));
        assert.equal(guardStore.readSlot(board,turn),1);
        for (const p of pieces) if (p.color===turn) assert.equal(legalTargetsFor(board.slice().reverse(),p.at,bans).length,0);
        break;
      }
      assert.deepEqual(hit,localTablebase(board,turn,history,[]));
      assert.equal(hit.outcome,turn===winner?1:-1);
      assert.ok(hit.distance>0 && hit.distance<=38);
      if (expected!==undefined) assert.equal(hit.distance,expected);
      assert.ok(!seen.has(setup+turn));seen.add(setup+turn);
      assert.ok(history.length<60);
      if (extended) {
        const h=reversibleHistory(board,turn,history);
        requests.push(`${setup} ${Number(turn==='black')} ${h.origin} ${Number(h.first==='black')} ${h.moves.join('')||'-'}`);
        answers.push(`ok ${hit.code} ${hit.outcome} ${hit.distance}`);
      }
      const [x,y,u,v]=Array.from(hit.code,Number);
      assert.ok(canMove(board.slice().reverse(),9-y,x,9-v,u));
      if (board[v][u]) {
        assert.equal(board[v][u],swap?4:11);
        assert.equal(hit.distance,1);
        conversion=history.length+1;
        expected=undefined;
      } else expected=hit.distance-1;
      const step=advanceBoard({pieces,turn},{col:x,row:y},{col:u,row:v});
      history.push(step.snapshot);pieces=step.pieces;turn=opposite(turn);
      setup=afterMove(setup,hit.code);
      assert.deepEqual(step.snapshot.after,readBoard(setup));
    }
    assert.ok(conversion && conversion<history.length);
    if (first==='red' && !mirror && !swap) {
      if (tail==='000000000/003504000') assert.deepEqual([conversion,history.length],[25,31]);
      if (origin===guardedHorse) assert.deepEqual([conversion,history.length],[27,35]);
    }
    games++;plies+=history.length;
  }
  t.diagnostic(`${games} games and ${plies} plies with real reversible histories`);
  if (!existsSync(exe) || !existsSync(resolve(dir,'HEEAA-A.xqt'))) return t.diagnostic('Build --horse-guards for C++ comparison');
  const replies=execFileSync(exe,['probe',dir],{input:requests.join('\n')+'\n',encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
  assert.equal(replies.length,requests.length);
  for (const [i,row] of replies.entries()) assert.equal(row,answers[i],requests[i]);
  t.diagnostic(`${requests.length} C++ and app moves, outcomes and distances agree`);
});

test('a blocked horse leg, a capturable horse, bans and a 59-ply clock override simpler diagrams',()=>{
  const leg='000000000/0000c0000/00000b000/000000000/000000000/003000000/002000000/000400000/000000000/000500000';
  const stripped=leg.replace('003000000','000000000').replace('000400000','000000000');
  assert.equal(tb.probe(readBoard(stripped),'red').code,'2614');
  assert.ok(!canMove(readBoard(leg).reverse(),3,2,5,1));
  assert.equal(localEndgame(readBoard(leg),'red',[],[]).code,'2507');
  // Both generals on the middle file require an actual screen. It must not
  // disappear through symmetry reduction or when the player tries to move it.
  const center=guardedHorse.slice(0,-19)+'000040000/003054300';
  const open=center.replace('000040000','000000000');
  assert.ok(localTablebase(readBoard(center),'red',[],[]));
  assert.equal(localTablebase(readBoard(open),'red',[],[]),undefined);
  assert.equal(localTablebase(readBoard(open),'black',[],[]),undefined);
  const exposed=guardedHorse.replace('000000020','000000000').replace('0000c0000','0000c2000');
  const save=localEndgame(readBoard(exposed),'black',[],[]);
  assert.deepEqual([save.code,save.outcome,save.distance],['4151',0,null]);
  assert.equal(drawReason(readBoard(afterMove(exposed,save.code)),'red',[]),'no attacking material');
  assert.equal(localEndgame(readBoard(exposed),'black',[],[save.key]),undefined);
  const late=replay(guardedHorse,'black',
    '414048374041694741407785404137484142394942414769414085774041775641405644404144234140290740412331414031504041493941406987'+
    '40415071414039495241072941527183404149394140393840413837414287654241294741428375424175634140658740506355524155744152');
  assert.equal(late.history.length,59);
  assert.equal(guardStore.probe(late.board,late.turn).distance,27);
  assert.equal(localTablebase(late.board,late.turn,late.history,[]),undefined);
  assert.equal(proveTableMove(guardStore.readSlot,late.board,late.turn,late.history,[],{nodes:128}).outcome,0);
});

test('the conversion witness decreases at every ply through a real history',()=>{
  let line='', setup=horse;
  for (let d=26;d>0;d--) {
    const {hit,board,turn}=replay(horse,'black',line);
    assert.equal(hit?.distance,d);
    assert.equal(hit.outcome,turn==='red'?1:-1);
    const [,,u,v]=Array.from(hit.code,Number);
    if (d>1) assert.equal(board[v][u],0);
    setup=afterMove(setup,hit.code);
    line+=hit.code;
    assert.deepEqual(replay(horse,'black',line).board,readBoard(setup));
  }
});

test('long check, long chase, third occurrence, end of clock and fresh capture are distinguished',()=>{
  const check='000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000';
  const chase='00000c000/000000000/009000000/000000000/000000000/000000000/000100000/000000000/000000000/000050000';
  for (const [start,loop] of [[check,'4333304033434030'],[chase,'3626223426363422']]) {
    const result=replay(start,'red',loop.repeat(2));
    assert.ok(result.bans.includes(codeKey(loop.slice(0,4))));
    assert.equal(result.hit,undefined);
    assert.equal(tb.probe(result.board,'red',result.history),undefined);
    assert.equal(proveTableMove(tb.readSlot,result.board,result.turn,result.history,[],{nodes:128}),undefined);
  }
  const quiet='0203404103024140';
  assert.equal(replay(cannon,'red',quiet).hit.outcome,0);
  assert.equal(replay(cannon,'red',quiet.repeat(2)).hit,undefined);
  const late=replay(horse,'black',clock);
  assert.equal(late.history.length,59);
  assert.equal(tb.probe(late.board,late.turn)?.distance,17);
  assert.equal(late.hit,undefined);
  const verify=(limits,bans=[])=>proveTableMove(tb.readSlot,late.board,late.turn,late.history,bans,limits);
  const end=verify({nodes:128});
  assert.equal(end.outcome,0);
  assert.equal(end.distance,null);
  assert.ok(end.proofNodes>1 && end.proofNodes<=128);
  assert.equal(verify({nodes:1}),undefined);
  assert.equal(verify({nodes:128,deadline:0}),undefined);
  assert.equal(verify({nodes:128},[end.key]),undefined);
  assert.equal(replay(horse,'black',clock+'2342').hit,undefined);
  const before='0000c0000/000000000/000000000/e00000000/600000000/000000000/000000000/000000000/000500000/000000000';
  const after=replay(before,'black','0304');
  assert.deepEqual(after.hit,tb.probe(after.board,'red'));
  assert.ok(after.hit);
});

test('a mismatched reversible suffix cannot be treated as a fresh position or a certified clock draw',()=>{
  const {history,board,turn}=replay(horse,'black',clock);
  const clean=replay(horse,'black',clock.slice(0,4));
  assert.ok(clean.hit);
  assert.equal(tb.probe(clean.board,clean.turn,[{...clean.history[0],turn:clean.turn}]),undefined);
  assert.equal(tb.probe(clean.board,clean.turn,[{...clean.history[0],before:readBoard(cannon)}]),undefined);
  for (const change of [{turn:'red'},{before:readBoard(cannon)},{move:history[1].move}]) {
    const corrupted=[...history];
    corrupted[12]={...history[12],...change};
    assert.equal(tb.probe(board,turn,corrupted,[]),undefined);
    assert.equal(proveTableMove(tb.readSlot,board,turn,corrupted,[],{nodes:128}),undefined);
  }
});

test('unsupported, unproven, forbidden and damaged roots all fail closed',()=>{
  const board=readBoard(cannon);
  assert.equal(tb.probe(board,'red',[],[codeKey('0200')]),undefined);
  assert.equal(tb.probe(readBoard(pending),'red'),undefined);
  assert.equal(tb.probe(readBoard('00000c000/000010000/000000000/000000000/000000000/000000000/000000000/000000000/000500000/000000000'),'black'),undefined);
  assert.equal(tb.probe(readBoard(cannon.replace('600','000')),'red'),undefined);
  assert.equal(tableIndex(readBoard(cannon.replace('600','111')),'red'),undefined);
  assert.equal(tableIndex(readBoard(cannon.replace('600','1236')),'red'),undefined);
  assert.equal(tableIndex(readBoard(cannon.replace('600','400')),'red'),undefined);
  assert.equal(tableIndex(readBoard(cannon.replace('500','000')),'red'),undefined);
  assert.equal(createTablebase({...pack,version:1}).probe(board,'red'),undefined);
  const id=tableIndex(board,'red').id;
  const table=pack.tables[id];
  const [hash,text]=table.blocks[0];
  for(const blocks of [[],[[hash^1,text]],[[hash,'!!!!']],[[hash,text.slice(0,8)]]]) {
    const broken=createTablebase({...pack,tables:{[id]:{...table,blocks}}});
    assert.equal(broken.probe(board,'red'),undefined);
    assert.throws(()=>broken.verify());
  }
  assert.equal(tb.probe(board,'red').outcome,0);
});

test('a missing five-piece root can use a verified conversion, never a missing or corrupt child',()=>{
  const setup='00000c000/000000000/00020b000/000000000/00e000000/000000000/000000000/000000000/000000000/000005000';
  for (const mirror of [true,false]) for (const swap of [true,false]) {
    const {id,move}=orient(setup,'red',mirror,swap);
    const board=readBoard(id.slice(1)), side=swap?'black':'red', code=move('3224');
    assert.equal(smaller.readSlot(board,side),0);
    const full=tb.probe(board,side);
    assert.equal(full.outcome,1);
    assert.equal(full.code,code);
    const solve=read=>proveTableMove(read,board,side,[],[],{nodes:128});
    const answer=solve(smaller.readSlot);
    assert.equal(answer.outcome,1);
    assert.equal(answer.code,code);
    assert.equal(answer.proofNodes,2);
    assert.equal(solve(()=>0),undefined);
    const child=readBoard(afterMove(id.slice(1),code));
    const index=tableIndex(child,opposite(side));
    const table=pack.tables[index.id];
    const blocks=table.blocks.map(([hash,data,stride])=>[hash^1,data,stride]);
    const bad=createTablebase({...pack,tables:{[index.id]:{...table,blocks}}});
    assert.equal(solve(bad.readSlot),undefined);
  }
  for (const bad of [setup.replace('00020b000','00020000b'),setup.replace('00020b000','0002000b0'),
      setup.replace('00020b000','000200000'),setup.replace('00020b000','00020b001')]) {
    assert.equal(proveTableMove(smaller.readSlot,readBoard(bad),'red',[],[],{nodes:128}),undefined);
  }
  const malformed=readBoard(setup);
  malformed[2][5]=15;
  assert.equal(proveTableMove(smaller.readSlot,malformed,'red',[],[],{nodes:128}),undefined);
});

test('offline win certificates require the exact root, legal strategy and every defence',()=>{
  const read=(_,board,turn)=>tb.readSlot(board,turn);
  const request=`${ruleWin} 0 ${ruleWin} 0 -`;
  const proof='win 3837 1 38 3837*........3738*...3837*........3738*.........';
  const result=verifyStrategy(request,proof,read,38);
  assert.equal(result.best,'3837');
  assert.equal(result.outcome,1);
  assert.ok(result.checked>20 && result.checked<=38);
  const negative='win 4050 -1 44 *...3837*........3738*...3837*........3738*...........';
  assert.equal(verifyStrategy(`${ruleLoss} 1 ${ruleLoss} 1 -`,negative,read,44).outcome,-1);
  for(const corrupt of [proof.slice(0,-1),proof+'.',proof.replace(' 1 ',' -1 '),proof.replace('38 ','1 '),
                        proof.replace('3837','3938'),proof.replace('3738','3737'),proof.replace('*','.'),
                        'win 3837 1 38 .',proof.replace('...','..')]) {
    assert.throws(()=>verifyStrategy(request,corrupt,read,38));
  }
  assert.throws(()=>verifyStrategy(request,proof,read,37));
  assert.throws(()=>verifyStrategy(request,proof,()=>0,38));
  assert.throws(()=>verifyStrategy(`${ruleWin} 0 ${ruleWin} 0 3837`,proof,read,38));
  const dir=resolve(process.env.CHESS_TABLEBASE_DIR??'modules/xiangqi-engine/build/tablebases');
  const binary=process.env.CHESS_TABLEBASE_EXE??resolve('modules/xiangqi-engine/build/release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
  if (!existsSync(binary) || !existsSync(resolve(dir,'R-H.xqt'))) return;
  const cases=[];
  for(const mirror of [false,true]) for(const swap of [false,true]) for(const [board,turn,score] of [[ruleWin,'red',1],[ruleLoss,'black',-1]]) {
    const {id}=orient(board,turn,mirror,swap);
    const root=`${id.slice(1)} ${Number(id[0]==='b')}`;
    cases.push([`${root} ${root} -`,score]);
  }
  const rows=execFileSync(binary,['review',dir,'40000'],{input:cases.map(([req])=>req+'\n').join(''),encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
  assert.equal(rows.length,cases.length);
  for(const [i,[request,outcome]] of cases.entries()) assert.equal(verifyStrategy(request,rows[i],read,40000).outcome,outcome);
});

test('actual 57–59 ply histories agree with exhaustive rule play through the clock',t=>{
  // This oracle never looks at the class under test. Only a capture can use
  // a fresh smaller table. Every reversible edge is played to a terminal.
  const directory=resolve(process.env.CHESS_TABLEBASE_DIR??'modules/xiangqi-engine/build/tablebases');
  const binary=process.env.CHESS_TABLEBASE_EXE??resolve('modules/xiangqi-engine/build/release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
  const cpp=existsSync(binary) && existsSync(resolve(directory,'AP-A.xqt'));
  const inputs=[], expected=[];
  let seed=203071, nodes=0, roots=0, direct=0, proved=0, offlineProofs=0, captures=0;
  let missingRoots=0,missingProofs=0;
  function random(n) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(seed/2**32*n);
  }
  function state(pieces,turn,history) {
    const board=encode(pieces), rules=board.slice().reverse();
    const bans=repetitionBans(history,pieces,board,turn);
    const moves=[];
    for (const p of pieces) if (p.color===turn) for (const to of legalTargetsFor(rules,p.at,bans)) {
      const from=p.at, code=`${from.col}${from.row}${to.col}${to.row}`;
      moves.push({from,to,code,capture:board[to.row][to.col]!==0});
    }
    const end=!moves.length ? -1 : drawReason(board,turn,history) ? 0 : null;
    return {board,pieces,turn,history,moves,end,bans};
  }
  function next(position,move) {
    const {pieces,snapshot}=advanceBoard(position,move.from,move.to);
    return state(pieces,opposite(position.turn),move.capture?[]:[...position.history,snapshot]);
  }
  function solve(s) {
    const scores=new Map();
    for (const m of s.moves) {
      nodes++;
      const child=next(s,m);
      let value=child.end;
      if (value===null && m.capture) {
        captures++;
        value=tb.probe(child.board,child.turn)?.outcome;
        assert.ok(value!==undefined,'capture must reset into a solved smaller class');
      }
      if (value===null) value=Math.max(...solve(child).values());
      scores.set(m.code,-value||0);
    }
    return scores;
  }
  const size=Number(process.env.TABLEBASE_RULE_SAMPLES??24);
  const starts=[[horse,'black'],[ruleWin,'red'],[ruleLoss,'black'],[cannon,'red'],[example,'red'],[five,'red'],[pending,'red']];
  for (let trial=0;trial<200*size && roots<size;trial++) {
    const [setup,side]=starts[trial%starts.length];
    let s=state(decodeSetup(setup),side,[]);
    const remaining=1+roots%3;
    while (s.history.length<60-remaining && s.end===null) {
      const quiet=s.moves.filter(m=>!m.capture);
      if (!quiet.length) break;
      s=next(s,quiet[random(quiet.length)]);
    }
    if (s.history.length!==60-remaining || s.end!==null || s.bans.size) continue;
    roots++;
    const {board,turn,history}=s;
    const scores=solve(s), best=Math.max(...scores.values());
    if (s.pieces.length===5) {
      missingRoots++;
      assert.equal(smaller.readSlot(board,turn),0);
      const check=proveTableMove(smaller.readSlot,board,turn,history,[],{nodes:128});
      if (check) {
        assert.equal(check.outcome,best);
        assert.equal(scores.get(check.code),best);
        missingProofs++;
      }
    }
    const hit=tb.probe(board,turn,history,[]);
    if (hit) {
      assert.equal(hit.outcome,best);
      assert.equal(scores.get(hit.code),best);
      direct++;
    } else {
      const check=proveTableMove(tb.readSlot,board,turn,history,[],{nodes:128});
      if (check) {
        assert.equal(check.outcome,best);
        assert.equal(scores.get(check.code),best);
        assert.ok(check.proofNodes<=128);
        offlineProofs++;
      }
    }
    const h=reversibleHistory(board,turn,history);
    const diagram=board.map(r=>r.map(p=>p.toString(16)).join('')).join('/');
    const line=`${diagram} ${Number(turn==='black')} ${h.origin} ${Number(h.first==='black')} ${h.moves.join('')} prove`;
    // A deliberately bad preference must not change a proven outcome.
    const inferior=[...scores].find(([,v])=>v<best);
    for (const suffix of inferior?['',' hint='+inferior[0]]:['']) {
      inputs.push(line+suffix);
      expected.push({best,scores});
    }
  }
  assert.equal(roots,size);
  assert.ok(direct && captures && offlineProofs);
  if (size>=24) assert.ok(missingRoots && missingProofs);
  if (cpp) {
    const output=execFileSync(binary,['probe',directory],{input:inputs.join('\n')+'\n',encoding:'utf8',windowsHide:true})
      .trim().split(/\r?\n/);
    assert.equal(output.length,inputs.length);
    for (const [i,reply] of output.entries()) {
      if (inputs[i].includes(' hint=') && output[i-1]!=='miss') assert.equal(reply,output[i-1]);
      if (reply==='miss' || reply.startsWith('hint ')) continue;
      const [tag,code,value,work]=reply.split(' ');
      assert.match(tag,/^(ok|proof)$/,reply);
      assert.equal(+value,expected[i].best,inputs[i]);
      assert.equal(expected[i].scores.get(code),expected[i].best,inputs[i]);
      if (tag==='proof') {assert.ok(+work>0 && +work<=2048);proved++;}
    }
    assert.ok(proved>0);
  }
  t.diagnostic(JSON.stringify({roots,nodes,captures,direct,offlineProofs,missingRoots,missingProofs,proved,cpp}));
});

test('published study positions agree with independent graph proofs and the C++ reader',t=>{
  const lines=[],expected=[];
  let overlap=0, independent=0, sparse=0;
  for (const [id] of indexStudies(library.studies).positions) {
    const setup=id.slice(1),turn=id[0]==='r'?'red':'black';
    const board=readBoard(setup);
    const hit=tb.probe(board,turn);
    if (!hit) continue;
    const sparseHit=!pack.tables[tableIndex(board,turn).id];
    if (sparseHit) sparse++;
    const [x,y,u,v]=Array.from(hit.code,Number);
    assert.ok(canMove(board.slice().reverse(),9-y,x,9-v,u),id);
    const proof=library.proofs[id];
    if (proof) {
      assert.equal(hit.outcome,proof.outcome,id);
      if (proof.complete) assert.equal(proof.moves[hit.code],hit.outcome,id);
      overlap++;
      if (!proof.tablebase) independent++;
    }
    const root=`${setup} ${Number(turn==='black')}`;
    lines.push({request:`${root} ${root} -`,material:tableIndex(board,turn).id,sparseHit});
    expected.push(`ok ${hit.code} ${hit.outcome} ${hit.distance??0}`);
  }
  assert.ok(lines.length>=1423 && sparse>=953,lines.length+' hits');
  assert.ok(overlap>=221,overlap+' graph comparisons');
  const dir=resolve(process.env.CHESS_TABLEBASE_DIR??'modules/xiangqi-engine/build/tablebases');
  const exe=process.env.CHESS_TABLEBASE_EXE??resolve('modules/xiangqi-engine/build/release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
  if (!existsSync(exe) || !existsSync(resolve(dir,'KK.xqt'))) return t.diagnostic('Build local tables for the optional C++ comparison');
  const list=execFileSync(exe,['list'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
  const available=new Set(list.map(row=>row.split(' ')).filter(([name])=>existsSync(resolve(dir,name+'.xqt'))).map(([,id])=>+id));
  const indexes=lines.map((_,i)=>i).filter(i=>available.has(lines[i].material));
  const actual=execFileSync(exe,['probe',dir],{input:indexes.map(i=>lines[i].request).join('\n')+'\n',encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
  assert.equal(actual.length,indexes.length);
  for (const [j,row] of actual.entries()) assert.equal(row,expected[indexes[j]],lines[indexes[j]].request);
  t.diagnostic(`Compared ${lines.length} offline decisions (${sparse} sparse), ${overlap} study proofs (${independent} older graph), ${actual.length} C++`);
});
