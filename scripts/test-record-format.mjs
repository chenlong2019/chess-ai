import assert from 'node:assert/strict';
import test from 'node:test';
import { applyStudyMove, deleteRecordVariation, exportPgn, getReviewPosition, mergeStudySnapshot, parseRecordText, recordLine, withRecordAnnotation } from '../src/xiangqi/recordFormat.ts';

const legacy = {
  format: 'xiangqi-record', version: 1, initialTurn: 'red', turn: 'red', cursor: 2,
  moves: [['red', 7, 7, 4, 7], ['black', 7, 0, 6, 2]],
};

test('legacy JSON and training results export using ICCS coordinates', () => {
  const body = JSON.stringify({ ...legacy, learning: { result: '1-0', timeline: [] } });
  const pgn = exportPgn(body, '复盘 "甲"');
  assert.match(pgn, /\[Format "ICCS"\]/);
  assert.match(pgn, /1\. H2-E2 H9-G7/);
  const record = parseRecordText('\ufeff' + pgn);
  assert.equal(record.pgnHeaders.Event, '复盘 "甲"');
  assert.equal(record.result, '1-0');
  assert.deepEqual(record.moves, legacy.moves);
  assert.equal(parseRecordText(JSON.stringify(legacy)).cursor, 2);
});

test('annotations survive JSON editing, PGN interchange, and removal', () => {
  const note = '注意 {双车}。\n\n同一行内的 } 也可以保存。';
  let body = withRecordAnnotation(JSON.stringify(legacy), 0, '起局说明');
  body = withRecordAnnotation(body, 1, note);
  body = withRecordAnnotation(body, 2, '马跳正着');
  let record = parseRecordText(exportPgn(body));
  assert.deepEqual(record.annotations, { 0: '起局说明', 1: note, 2: '马跳正着' });
  record = parseRecordText(withRecordAnnotation(body, 1, ''));
  assert.deepEqual(record.annotations, { 0: '起局说明', 2: '马跳正着' });
  assert.throws(() => withRecordAnnotation(body, 3, '不存在的一着'), /手数/);
});

test('custom FEN, Black to move and the move number round trip', () => {
  const text = '[SetUp "1"]\n[FEN "4k4/9/9/9/9/9/9/9/9/3K5 b - - 0 17"]\n\n17...e9-e8 {退将} 18. D0D1 1/2-1/2';
  const record = parseRecordText(text);
  assert.equal(record.initialTurn, 'black');
  assert.equal(record.setup, '0000c0000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000');
  assert.deepEqual(record.moves, [['black', 4, 0, 4, 1], ['red', 3, 9, 3, 8]]);
  const exported = exportPgn(JSON.stringify(record));
  assert.match(exported, /17\.\.\. E9-E8/);
  assert.match(exported, /18\. D0-D1/);
  assert.equal(parseRecordText(exported).result, '1/2-1/2');
});

test('edited studies preserve skipped turns and the final side', () => {
  const study = { ...legacy, moves: [legacy.moves[0], ['red', 1, 9, 2, 7]], turn: 'red' };
  const record = parseRecordText(exportPgn(JSON.stringify(study)));
  assert.deepEqual(record.moves, study.moves);
  assert.equal(record.turn, study.turn);
});

test('malformed files and unsupported variations cannot silently truncate the game', () => {
  assert.throws(() => parseRecordText('1. H2-E2 (1. B0-C2) *'), /变着/);
  assert.throws(() => parseRecordText('1. H2-E2 }'), /无法读取/);
  assert.throws(() => parseRecordText('[Result "0-1"]\n1. H2-E2 1-0'), /不一致/);
  assert.throws(() => parseRecordText('[SetUp "1"]\n*'), /FEN/);
  assert.throws(() => parseRecordText('[FEN "9/9 w - - 0 1"]\n*'), /十行九列/);
  assert.throws(() => parseRecordText(JSON.stringify({ ...legacy, annotations: { 99: '错误' } })), /注解/);
});

test('CBL variations inherit positions and notes only through their common ancestor', () => {
  const main = { ...legacy, annotations: { 0: '起局', 1: '共有注解', 2: '实战' }, variations: [
    { parent: -1, start: 1, moves: [['black', 1, 0, 2, 2], ['red', 1, 9, 2, 7]], annotations: { 1: '第一变', 2: '原续着' } },
    { parent: 0, start: 2, moves: [['red', 7, 9, 6, 7]], annotations: { 1: '第二变' } },
  ] };
  const text = JSON.stringify(main);
  const nested = recordLine(parseRecordText(text), 1);
  assert.deepEqual(nested.moves, [main.moves[0], main.variations[0].moves[0], main.variations[1].moves[0]]);
  assert.deepEqual(nested.annotations, { 0:'起局', 1:'共有注解', 2:'第一变', 3:'第二变' });
  assert.deepEqual(parseRecordText(exportPgn(JSON.stringify(nested))).moves, nested.moves);
  let body = withRecordAnnotation(text, 1, '跨线路可见', 1);
  body = withRecordAnnotation(body, 2, '父变更新', 1);
  body = withRecordAnnotation(body, 3, '子变更新', 1);
  const updated = parseRecordText(body);
  assert.deepEqual(recordLine(updated, 0).annotations, { 0:'起局', 1:'跨线路可见', 2:'父变更新', 3:'原续着' });
  assert.deepEqual(updated.annotations, { 0:'起局', 1:'跨线路可见', 2:'实战' });
  assert.equal(recordLine(updated, 1).annotations[3], '子变更新');
  assert.throws(() => withRecordAnnotation(text, 4, '超出分支', 0), /手数/);
  const corrupt = structuredClone(main);
  corrupt.variations[0].parent = 1;
  assert.throws(() => parseRecordText(JSON.stringify(corrupt)), /变着/);
});

test('trying moves on shared prefixes follows the intended existing line or adds a sibling', () => {
  const r = { ...legacy, result: '1-0', annotations: { 1:'双方共有' }, variations: [
    { parent:-1, start:1, moves:[['black', 0,3,0,4], ['red',1,9,2,7]], annotations:{1:'书中着法'} },
    { parent:0, start:2, moves:[['red',7,9,6,7]] },
    { parent:-1, start:1, moves:[['black',1,0,2,2]] },
  ] };
  const original = JSON.stringify(r);
  for (const [cursor,move,line] of [[0,r.moves[0],1], [1,r.variations[0].moves[0],1],
    [1,r.moves[1],-1], [1,r.variations[2].moves[0],2], [2,r.variations[0].moves[1],0]]) {
    const choice = applyStudyMove(r,1,cursor,move,'');
    assert.equal(choice.record,r);
    assert.equal(choice.ply,cursor+1);
    assert.equal(choice.lineIndex,line);
  }
  const a = ['black',6,3,6,4], b = ['red',0,6,0,5], c = ['red',2,6,2,5];
  const first = applyStudyMove(r,1,1,a,'卒7进1');
  const second = applyStudyMove(first.record,first.lineIndex,2,b,'兵9进1');
  const different = applyStudyMove(second.record,second.lineIndex,2,c,'兵7进1');
  assert.equal(first.lineIndex,3);
  assert.equal(second.lineIndex,3);
  assert.equal(different.lineIndex,4);
  assert.deepEqual(first.record.variations[3], { parent:-1,start:1,moves:[a],study:true,firstMoveName:'卒7进1' });
  assert.deepEqual(second.record.variations[3].moves,[a,b]);
  assert.equal(different.record.variations[4].parent,3);
  for(const [k,line] of [[3,[r.moves[0],a,b]],[4,[r.moves[0],a,c]]]) {
    assert.deepEqual(recordLine(parseRecordText(JSON.stringify(different.record)),k).moves,line);
  }
  assert.equal(JSON.stringify(r),original);
});

test('deleting an imported variation prunes interleaved descendants and reindexes surviving notes and lines', () => {
  const horse = ['red',1,9,2,7], pawn = ['red',0,6,0,5], reply = ['black',6,3,6,4];
  const original = { ...legacy, result:'1/2-1/2', annotations:{0:'开局',2:'主线注解'}, variations:[
    { parent:-1,start:1,moves:[['black',0,3,0,4],horse],annotations:{1:'删去'} },
    { parent:-1,start:1,moves:[['black',1,0,2,2],horse],annotations:{1:'保留'} },
    { parent:0,start:2,moves:[pawn,reply] },
    { parent:1,start:2,moves:[pawn],study:true,annotations:{1:'子变注解'} },
    { parent:0,start:3,moves:[reply],study:true },
    { parent:2,start:3,moves:[['black',7,0,6,2]] },
  ] };
  const before = JSON.stringify(original);
  const cut = deleteRecordVariation(original,0);
  assert.deepEqual([cut.lineIndex,cut.ply,cut.removedCount],[-1,1,4]);
  const restored = parseRecordText(JSON.stringify(cut.record));
  assert.deepEqual(restored.variations.map(v=>v.parent),[-1,0]);
  for (const [index,oldIndex] of [[0,1],[1,3]]) {
    assert.deepEqual(recordLine(restored,index),recordLine(original,oldIndex));
  }
  assert.deepEqual(cut.record.moves,original.moves);
  assert.deepEqual(cut.record.annotations,original.annotations);
  assert.equal(cut.record.result,original.result);
  assert.equal(JSON.stringify(original),before);

  for (const [saved,expected] of [
    [{lineIndex:3,ply:3},{lineIndex:1,ply:3}], // saved sibling's child shifts into index 1
    [{lineIndex:5,ply:4},{lineIndex:-1,ply:1}], // saved grandchild is also removed
    [{lineIndex:-1,ply:2},{lineIndex:-1,ply:2}],
  ]) {
    const changed = deleteRecordVariation({...original,reviewPosition:saved},0).record;
    assert.deepEqual(getReviewPosition(parseRecordText(JSON.stringify(changed))),expected);
  }
  // The picker can delete a different line while a nested sibling is selected.
  assert.deepEqual(cut.remap({lineIndex:3,ply:1}),{lineIndex:1,ply:1});
  assert.deepEqual(cut.remap({lineIndex:1,ply:2}),{lineIndex:0,ply:2});
  assert.deepEqual(cut.remap({lineIndex:-1,ply:0}),{lineIndex:-1,ply:0});
  assert.equal(cut.remap({lineIndex:5,ply:4}),null);
  const leaf = deleteRecordVariation(restored,1);
  assert.equal(leaf.remap({lineIndex:1,ply:3}),null);
  assert.deepEqual([leaf.lineIndex,leaf.ply,leaf.removedCount],[0,2,1]);
  const last = deleteRecordVariation(leaf.record,0);
  assert.equal(parseRecordText(JSON.stringify(last.record)).variations,undefined);
  assert.throws(()=>deleteRecordVariation(restored,-1),/主线/);
  for (const bad of [-2,12,0.5]) assert.throws(()=>deleteRecordVariation(restored,bad),/找不到/);
});

test('reopening a saved game restores the recorded line and ply, including a shared opening', () => {
  const branch = {parent:-1,start:1,moves:[['black',0,3,0,4],['red',1,9,2,7]]};
  const record = {...legacy,variations:[branch]};
  const reopen = saved => getReviewPosition(parseRecordText(JSON.stringify({...record,reviewPosition:saved})));
  for (const saved of [{lineIndex:-1,ply:2},{lineIndex:0,ply:3},{lineIndex:0,ply:0}]) {
    assert.deepEqual(reopen(saved),saved);
  }
  for (const invalid of [undefined,null,{},'bad',{lineIndex:1,ply:0},{lineIndex:0,ply:4},
    {lineIndex:-1,ply:3},{lineIndex:0.1,ply:1},{lineIndex:-1,ply:-1}]) {
    assert.deepEqual(reopen(invalid),{lineIndex:-1,ply:0});
  }
  const saved = {...record,reviewPosition:{lineIndex:0,ply:3}};
  const live = {...legacy,moves:[...legacy.moves,['red',0,6,0,5]]};
  const merged = mergeStudySnapshot(JSON.stringify(saved),JSON.stringify(live));
  assert.deepEqual(getReviewPosition(parseRecordText(merged)),saved.reviewPosition);
  const visited = {...legacy,reviewPosition:{lineIndex:-1,ply:2},annotations:{1:'先前注解'}};
  const changed = {...legacy,moves:[legacy.moves[0],branch.moves[0]]};
  const updated = parseRecordText(mergeStudySnapshot(JSON.stringify(visited),JSON.stringify(changed)));
  assert.deepEqual(getReviewPosition(updated),{lineIndex:-1,ply:1});
  assert.equal(updated.annotations,undefined);
});

test('continuing a finished game, imported variation or empty setup preserves their entire original lines', () => {
  const original = {...legacy,result:'1/2-1/2',pgnHeaders:{Result:'1/2-1/2'},variations:[
    {parent:-1,start:1,moves:[['black',0,3,0,4]],annotations:{1:'原变末手'}}
  ]};
  const reply = ['red',1,9,2,7];
  const mainEnd = applyStudyMove(original,-1,2,reply,'马八进七');
  const otherEnd = applyStudyMove(mainEnd.record,0,2,reply,'马八进七');
  const roundTrip = parseRecordText(JSON.stringify(otherEnd.record));
  assert.deepEqual(roundTrip.moves, original.moves);
  assert.deepEqual(roundTrip.variations[0],original.variations[0]);
  assert.equal(roundTrip.result,original.result);
  assert.equal(roundTrip.pgnHeaders.Result, original.result);
  assert.deepEqual(recordLine(roundTrip,1).moves,[...original.moves,reply]);
  assert.deepEqual(recordLine(roundTrip,2).moves,[original.moves[0],original.variations[0].moves[0],reply]);
  const noted = parseRecordText(withRecordAnnotation(JSON.stringify(roundTrip),3,'推演结论',2));
  assert.deepEqual(recordLine(noted,2).annotations,{2:'原变末手',3:'推演结论'});
  assert.equal(applyStudyMove(noted,-1,2,reply,'').record,noted);
  const empty = {...legacy,moves:[],cursor:0};
  const fromSetup = applyStudyMove(empty,-1,0,reply,'马八进七');
  assert.deepEqual(recordLine(parseRecordText(JSON.stringify(fromSetup.record)),0).moves,[reply]);
  assert.deepEqual(empty.moves,[]);
});

test('live snapshots carry forward archived notes and studies only at their true positions', () => {
  const redReply = ['red',1,9,2,7], other = ['red',2,6,2,5];
  const archived = applyStudyMove({...legacy,annotations:{0:'简介',2:'棋力分析'}},-1,2,redReply,'马8进7').record;
  archived.variations[0].annotations = {1:'推演说明'};
  const old = JSON.stringify(archived);
  const live = {...legacy,moves:[...legacy.moves,other],annotations:{3:'实战新注解'},result:'1-0',cursor:3,turn:'black'};
  const merged = parseRecordText(mergeStudySnapshot(old,JSON.stringify(live)));
  assert.deepEqual(merged.variations,archived.variations);
  assert.deepEqual(merged.annotations,{0:'简介',2:'棋力分析',3:'实战新注解'});
  assert.equal(merged.result,'1-0');
  assert.deepEqual(merged.moves,live.moves);
  assert.deepEqual(recordLine(merged,0).moves,[...legacy.moves,redReply]);
  // Entering a studied branch for real, undoing through its origin, or
  // changing the board requires retaining the previous score independently.
  for (const change of [
    {moves:[...legacy.moves,redReply]},
    {moves:legacy.moves.slice(0,1),cursor:1,annotations:{}},
    {moves:[legacy.moves[0],['black',0,3,0,4],other]},
    {initialTurn:'black'},
    {annotations:{2:'另一份复盘结论'}},
  ]) assert.equal(mergeStudySnapshot(old,JSON.stringify({...live,...change})),null);
  const plain = JSON.stringify(legacy);
  assert.equal(mergeStudySnapshot(plain,JSON.stringify(live)),JSON.stringify(live));
  assert.equal(mergeStudySnapshot(JSON.stringify({...legacy,annotations:{0:'已删除'}}),plain),plain);
});
