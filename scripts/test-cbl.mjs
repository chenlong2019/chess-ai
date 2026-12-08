import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

// The application uses Metro's extensionless TS/JS imports.
const resolver = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL) {
    for (const ext of ['.ts', '.js']) {
      if (existsSync(new URL(specifier + ext, context.parentURL))) return next(specifier + ext, context);
    }
  }
  return next(specifier, context);
} });
const { decodeCbl } = await import('../src/xiangqi/cbl.ts');
const { parseRecordText } = await import('../src/xiangqi/recordFormat.ts');
resolver.deregister();

const start = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';
const join = (...parts) => Buffer.concat(parts);
function u32(number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(number);
  return bytes;
}
function field(value = '') {
  const bytes = Buffer.from(value);
  return join(u32(bytes.length), bytes);
}
function legacy(rows, comments, { compression = 1, preface = '', gameCount = 1 } = {}) {
  const setup = Buffer.from('1a2a3a4a5a6a7a8a9a2888173757779711213141516171819123831434547494', 'hex');
  const steps = rows.map(([depth, from, to]) => Buffer.from([depth, 0, from, to, 0, 0]));
  const game = join(setup, u32(1), field('event'), u32(1), field('game'),
    field(), field(), field(), field(), field('red'), field('black'), u32(3),
    field(), field(), field(), field(), field('intro||line 2'), Buffer.alloc(39), u32(steps.length), ...steps,
    Buffer.from(comments));
  const data = join(field(Buffer.from('c6e5c6d7', 'hex')), field(), field(), field(), field(),
    Buffer.alloc(38), u32(gameCount), field(preface), ...Array(gameCount).fill(join(u32(game.length + 4), game)));
  return join(Buffer.from('CCBridge'), u32(0x15), u32(compression), u32(data.length),
    compression ? deflateSync(data, { level: compression === 3 ? 9 : 1 }) : data);
}

test('GBK compressed library keeps opening, nested lines, sibling alternatives and notes', () => {
  const data = legacy([[1, 0x77, 0x47], [2, 0x70, 0x62], [3, 0x19, 0x27],
    [2, 0x03, 0x04], [3, 0x17, 0x16], [3, 0x19, 0x27], [2, 0x10, 0x22]],
  'one\r\n\r\nthree\r\nalt\r\n\r\nnested||line two\r\nsibling\r\n');
  const book = decodeCbl(data);
  assert.equal(book.title, '棋谱');
  assert.equal(book.games.length, 1);
  const record = JSON.parse(book.games[0].body);
  assert.equal(record.setup, start);
  assert.equal(record.result, '1/2-1/2');
  assert.equal(record.moves.length, 3);
  assert.deepEqual(record.annotations, { 0: 'intro\nline 2', 1: 'one', 3: 'three' });
  assert.deepEqual(record.variations.map(line => [line.parent, line.start, line.moves.length, line.annotations]),
    [[-1, 1, 2, { 1: 'alt' }], [0, 2, 1, { 1: 'nested\nline two' }], [-1, 1, 1, { 1: 'sibling' }]]);
  assert.equal(record.variations[0].firstMoveName, '卒1进1');
});

test('legacy archives keep the GBK library preface on the first game and preserve game notes', () => {
  const preface = Buffer.from('c6e5c6d77c7c41', 'hex'); // 棋谱||A
  for (const compression of [0, 1, 3]) {
    const archive = legacy([[1, 0x77, 0x47]], 'move note\r\n', { compression, preface, gameCount: 2 });
    const { games } = decodeCbl(archive);
    assert.equal(games.length, 2);
    const [first, second] = games.map(game => parseRecordText(game.body));
    assert.deepEqual(first.annotations, { 0: '【棋库简介】\n棋谱\nA\n\nintro\nline 2', 1: 'move note' });
    assert.deepEqual(second.annotations, { 0: 'intro\nline 2', 1: 'move note' });
  }
});

function modernRecord(version) {
  const v2 = version === 2, origin = v2 ? 2112 : 1856;
  const header = Buffer.alloc(origin + 102);
  header.write('CCBridge Record');
  header[19] = version;
  header.write('测试' + version, v2 ? 180 : 52, 'utf16le');
  header[v2 ? 2076 : 1820] = 2;
  header[origin] = 1;
  for (const [i, hex] of [...start.replaceAll('/', '')].entries()) {
    const piece = parseInt(hex, 16);
    header[origin + 8 + i] = piece === 0 ? 0 : piece + (piece < 8 ? 16 : 25);
  }
  function node(flags, a, b, note) {
    function square([x, y]) { return v2 ? y * 9 + x : x * 16 + y; }
    const bytes = Buffer.from([flags | (note ? 4 : 0), 0, square(a), square(b)]);
    return note ? join(bytes, field(Buffer.from(note, 'utf16le'))) : bytes;
  }
  return join(header, node(0, [0, 0], [0, 0], '开局'),
    node(0, [7, 7], [4, 7]), node(3, [7, 0], [6, 2], '主线'),
    node(1, [0, 3], [0, 4], '变着'));
}
function modernArchive(...records) {
  const library = Buffer.alloc(66624 + records.length * 276);
  library.write('CCBridgeLibrary');
  library.writeUInt32LE(3, 16);
  library.writeUInt32LE(records.length, 60);
  library.write('合集', 64, 'utf16le');
  const blocks = records.map((record, index) => {
    const slot = 66624 + index * 276;
    library.writeUInt32LE(7, slot);
    library.writeUInt32LE(index, slot + 4);
    library.writeUInt32LE(1, slot + 8);
    library.writeUInt32LE(record.length, slot + 12);
    const id = (index + 1).toString(16).padStart(8, '0') + '-0000-0000-0000-000000000000';
    library.write('{' + id + '}', slot + 20, 'utf16le');
    const block = Buffer.alloc(4096);
    record.copy(block);
    block.writeUInt32LE(index + 1, 20);
    return block;
  });
  return join(library, ...blocks);
}

test('UTF-16 CBL imports both CBR layouts with Unicode comments and branches', () => {
  const { title, games } = decodeCbl(modernArchive(modernRecord(1), modernRecord(2)));
  assert.equal(title, '合集');
  assert.deepEqual(games.map(({ title }) => title), ['测试1', '测试2']);
  for (const game of games) {
    const record = JSON.parse(game.body);
    assert.equal(record.setup, start);
    assert.equal(record.result, '0-1');
    assert.deepEqual(record.moves, [['red', 7, 7, 4, 7], ['black', 7, 0, 6, 2]]);
    assert.deepEqual(record.annotations, { 0: '开局', 2: '主线' });
    assert.deepEqual(record.variations[0].moves, [['black', 0, 3, 0, 4]]);
    assert.deepEqual(record.variations[0].annotations, { 1: '变着' });
  }
});

test('indexed libraries exclude deleted records and attach chapter pages to the adjacent game', () => {
  const chapter = modernRecord(2).subarray(0, 2214 + 8 + 4);
  chapter.fill(0, 2120, 2210);
  chapter[2214] = 5; // Root comment without any pieces or children
  const archive = modernArchive(chapter, modernRecord(2), modernRecord(2), chapter);
  archive.writeUInt32LE(5, 66624 + 2 * 276); // deleted entry still has an intact CBR body
  const book = decodeCbl(archive);
  assert.equal(book.games.length, 1);
  assert.equal(book.sections, 2);
  const record = JSON.parse(book.games[0].body);
  assert.equal(record.annotations[0], '【棋库章节】测试2\n开局\n\n开局');
  assert.equal(record.annotations[2], '主线\n\n【棋库章节】测试2\n开局');
});

test('corrupt archives, illegal branches and incomplete comments fail the whole import', () => {
  const source = legacy([[1, 0x77, 0x47]], 'comment\r\n');
  const oversized = Buffer.from(source);
  oversized.writeUInt32LE(0xffffffff, 16);
  assert.throws(() => decodeCbl(oversized), /64 MB/);
  const corrupt = Buffer.from(source);
  corrupt[corrupt.length - 1] ^= 1;
  assert.throws(() => decodeCbl(corrupt), /校验/);
  assert.throws(() => decodeCbl(source.subarray(0, -4)), /CBL/);
  assert.throws(() => decodeCbl(modernArchive(modernRecord(1), modernRecord(2).subarray(0, -8))), /CBL/);
  assert.throws(() => decodeCbl(legacy([[1, 0x77, 0x47], [1, 0x10, 0x22]], '\r\n\r\n')), /变着.*不合法/);
  assert.throws(() => decodeCbl(legacy([[1, 0x77, 0x47], [2, 0x70, 0x62]], 'just one\r\n')), /注解/);
  assert.throws(() => decodeCbl(Buffer.from('bad')), /无法识别/);
});

test('unknown compression and truncated or invalid GBK library prefaces are rejected', () => {
  const rows = [[1, 0x77, 0x47]];
  const unsupported = legacy(rows, '', { compression: 99 });
  assert.throws(() => decodeCbl(unsupported), /压缩方式/);
  const raw = legacy(rows, '', { compression: 0, preface: 'preface marker' });
  const lengthOffset = raw.indexOf('preface marker') - 4;
  raw.writeUInt32LE(raw.length, lengthOffset);
  assert.throws(() => decodeCbl(raw), /数据不完整/);
  assert.throws(() => decodeCbl(legacy(rows, '', { compression: 3, preface: Buffer.from([0x81]) })), /文字编码/);
});

// Supply the downloaded archive locally without redistributing its contents.
if (process.env.CBL_SAMPLE_FILE) test('全国最佳一盘棋 round-trips every main and variation node', () => {
  const { title, games } = decodeCbl(readFileSync(process.env.CBL_SAMPLE_FILE));
  assert.equal(title, '全国最佳一盘棋');
  assert.deepEqual(games.map(({ plies }) => plies), [85, 79, 190, 125, 141]);
  const records = games.map(game => JSON.parse(game.body));
  assert.deepEqual(records.map(r => r.variations.length), [8, 12, 6, 10, 6]);
  assert.deepEqual(records.map(r => r.moves.length + r.variations.reduce((n, v) => n + v.moves.length, 0)),
    [120, 185, 233, 192, 177]);
  assert.deepEqual(records.map(r => Object.keys(r.annotations).length +
    r.variations.reduce((n, v) => n + Object.keys(v.annotations ?? {}).length, 0)), [30, 26, 24, 21, 20]);
  assert.equal(records[0].pgnHeaders.Red, '李义庭');
  assert.match(records[0].annotations[4], /^黑方进3卒是屏风马应中炮/);
});

if (process.env.CBL_YINCHUAN_FILE) test('银川棋路 imports every game, variation and move comment', () => {
  const { title, games } = decodeCbl(readFileSync(process.env.CBL_YINCHUAN_FILE));
  assert.equal(title, '银川棋路');
  assert.equal(games.length, 45);
  assert.equal(games[0].title, '01. 一步软着足以致命');
  assert.equal(games.at(-1).title, '45. 完善自我成大业');
  const records = games.map(game => parseRecordText(game.body));
  const variations = records.flatMap(record => record.variations ?? []);
  assert.equal(variations.length, 9);
  assert.equal(records.reduce((sum, record) => sum + record.moves.length, 0), 4060);
  assert.equal(variations.reduce((sum, line) => sum + line.moves.length, 0), 90);
  const moveNotes = [...records, ...variations].flatMap(line => Object.keys(line.annotations ?? {}).filter(ply => ply !== '0'));
  assert.equal(moveNotes.length, 783);
  assert.match(records[0].annotations[0], /^【棋库简介】\n1975年/);
});
