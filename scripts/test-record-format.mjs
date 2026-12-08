import assert from 'node:assert/strict';
import test from 'node:test';
import { exportPgn, parseRecordText, withRecordAnnotation } from '../src/xiangqi/recordFormat.ts';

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
