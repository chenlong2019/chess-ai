import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {inspectPosition,loadPosition,playMove,toGameRecord} from '../skills/xiangqi-engine/scripts/position.mjs';

test('ICCS and Chinese moves agree and neither branch changes its parent', async () => {
  const root = await loadPosition();
  assert.equal(inspectPosition(root).legal.length,44);
  const a = playMove(root,'炮二平五');
  const b = playMove(root,'h2e2');
  assert.deepEqual(a.move,{code:'7747',iccs:'H2-E2',name:'炮二平五'});
  assert.deepEqual(inspectPosition(a.state),inspectPosition(b.state));
  assert.equal(inspectPosition(root).ply,0);
  assert.equal(playMove(a.state,'馬８進７').move.iccs,'H9-G7');
  assert.throws(()=>playMove(root,'A3-A5'),/非法/);
});

test('ambiguous Chinese moves require disambiguation and front is relative to the player', async () => {
  const state = await loadPosition({fen:'3k5/9/9/9/9/R8/9/9/R8/4K4 w - - 0 1'});
  assert.throws(()=>playMove(state,'车九平八'),/A4-B4.*A1-B1/);
  assert.equal(playMove(state,'前車平八').move.iccs,'A4-B4');
});

test('FEN turn and clock, the 60-ply draw, and checkmate ahead of that draw', async () => {
  const fen = inspectPosition(await loadPosition()).fen.replace('w - - 0 1','b - - 59 21');
  const advanced = playMove(await loadPosition({fen}),'马８进７').state;
  assert.match(inspectPosition(advanced).fen,/ w - - 60 22$/);
  assert.equal(inspectPosition(advanced).terminal.result,'1/2-1/2');
  assert.throws(()=>playMove(advanced,'炮二平五'),/棋局已结束/);
  const mate = await loadPosition({fen:'4k4/4RR3/9/9/9/9/9/9/9/3K5 b - - 60 23'});
  assert.deepEqual(inspectPosition(mate).terminal,{result:'1-0',reason:'将死'});
});

test('PGN and selected JSON variation replay the requested prefix; saving preserves the known FEN history', async t => {
  const dir = await mkdtemp(join(tmpdir(),'chess-skill-position-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const pgn = join(dir,'棋谱.pgn'), json = join(dir,'test.json');
  const fen = inspectPosition(await loadPosition()).fen.replace('0 1','12 17');
  await writeFile(pgn,`[FEN "${fen}"]\n[Result "*"]\n17. H2-E2 H9-G7 18. H0-G2 *`);
  const main = await loadPosition({record:pgn,ply:2});
  const report = inspectPosition(main);
  assert.equal(report.quietPlies,14);
  assert.equal(report.reversible.moves.length,2);
  assert.match(report.fen,/ w - - 14 18$/);
  const saved = toGameRecord(main);
  saved.variations=[{parent:-1,start:1,moves:[['black',1,0,2,2]]}];
  await writeFile(json,JSON.stringify(saved));
  assert.deepEqual(report,inspectPosition(await loadPosition({record:json})));
  const alternative = await loadPosition({record:json,line:1});
  assert.deepEqual(inspectPosition(alternative),inspectPosition(playMove(await loadPosition({record:pgn,ply:1}),'B9-C7').state));
  await assert.rejects(loadPosition({record:json,ply:3}),/超出/);
  await assert.rejects(loadPosition({record:json,line:2}),/找不到/);
});

test('after two checking cycles the checking move is banned while another move remains playable', async () => {
  let state = await loadPosition({fen:'3k5/9/9/4R4/9/9/9/9/9/5K3 w - - 0 1'});
  const cycle = ['E6-D6','D9-E9','D6-E6','E9-D9'];
  for (const step of [...cycle,...cycle]) state=playMove(state,step).state;
  const position=inspectPosition(state);
  assert.equal(position.terminal,null);
  assert.deepEqual(position.bans,['4333']);
  assert.throws(()=>playMove(state,'E6-D6'),/非法/);
});

test('resignation and agreed draws apply only at the end of the scored main line', async t => {
  const dir=await mkdtemp(join(tmpdir(),'chess-skill-result-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'ended.pgn');
  for(const result of ['0-1','1/2-1/2']) {
    await writeFile(file,`[Result "${result}"]\n1. H2-E2 H9-G7 ${result}`);
    const end=await loadPosition({record:file});
    assert.equal(inspectPosition(end).terminal.result,result);
    assert.equal(toGameRecord(end).result,result);
    assert.throws(()=>playMove(end,'H0-G2'),/棋局已结束/);
    assert.equal(inspectPosition(await loadPosition({record:file,ply:1})).terminal,null);
    assert.equal(inspectPosition(await loadPosition({fen:inspectPosition(end).fen})).terminal,null);
    const score=toGameRecord(end);
    score.variations=[{parent:-1,start:1,moves:[['black',1,0,2,2]]}];
    await writeFile(file,JSON.stringify(score));
    const alternative=await loadPosition({record:file,line:1});
    assert.equal(inspectPosition(alternative).terminal,null);
    assert.equal(toGameRecord(alternative).result,'*');
  }
});
