import { TextDecoder } from '@kayahr/text-encoding/no-encodings';
import '@kayahr/text-encoding/encodings/gbk';
import '@kayahr/text-encoding/encodings/utf-16le';
import { Unzlib } from 'fflate';
import { PIECE_LABEL } from './constants';
import { canMove } from './engine/ChessPieceRule';
import { moveToString } from './engine/chess-ai';
import { maxCblBytes } from './recordFileInput';
import { maxRecordChars, type Annotations, type GameRecord, type GameResult, type RecordMove, type RecordVariation } from './recordFormat';
import { decodeSetup, validateSetup } from './setup';
import type { Piece, PieceColor } from './types';

export interface CblGame {
  title: string;
  body: string;
  plies: number;
  result: GameResult;
}

const results: GameResult[] = ['*', '1-0', '0-1', '1/2-1/2'];
const gbk = new TextDecoder('gbk', { fatal: true });
const utf16 = new TextDecoder('utf-16le', { fatal: true });
const maxExpandedBytes = 64 * 1024 * 1024;
const maxDepth = 4096;

function damaged(detail: string): never {
  throw new Error(`CBL ${detail}`);
}

function decodeText(bytes: Uint8Array, decoder: TextDecoder) {
  try {
    return decoder.decode(bytes);
  } catch {
    return damaged('文字编码损坏');
  }
}

class Reader {
  private readonly view: DataView;
  readonly bytes: Uint8Array;
  position = 0;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  take(length: number) {
    const start = this.position;
    if (length < 0 || start + length > this.bytes.length) damaged('数据不完整');
    this.position += length;
    return this.bytes.subarray(start, this.position);
  }
  uint32() {
    const offset = this.position;
    this.take(4);
    return this.view.getUint32(offset, true);
  }
  string() {
    return decodeText(this.take(this.uint32()), gbk);
  }
}

function hasSignature(bytes: Uint8Array, offset: number, signature: string) {
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature.charCodeAt(i)) return false;
  }
  return true;
}

function unpack(bytes: Uint8Array, size: number) {
  if (size > maxExpandedBytes) damaged('解压后的棋库超过 64 MB');
  if (bytes.length < 6) damaged('压缩数据不完整');
  const output = new Uint8Array(size);
  let position = 0;
  const stream = new Unzlib(chunk => {
    if (position + chunk.length > size) damaged('解压长度错误');
    output.set(chunk, position);
    position += chunk.length;
  });
  // Limit each inflation step as well as the complete output on mobile.
  try {
    for (let offset = 0; offset < bytes.length; offset += 4096) {
      const end = Math.min(offset + 4096, bytes.length);
      stream.push(bytes.subarray(offset, end), end === bytes.length);
    }
  } catch {
    return damaged('压缩数据损坏');
  }
  if (position !== size) damaged('解压长度错误');
  // fflate does not verify zlib's trailing Adler-32.
  let a = 1, b = 0;
  for (let i = 0; i < size;) {
    const end = Math.min(i + 5552, size);
    while (i < end) { a += output[i++]; b += a; }
    a %= 65521;
    b %= 65521;
  }
  const checksum = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0);
  if (b * 65536 + a !== checksum) damaged('压缩校验失败');
  return output;
}

// Both CBL layouts store a depth-first move tree. Keep one reversible board
// and one stack of active ancestors, including when a variation has variations.
interface Step { depth: number; from: number; to: number; note: string }
interface Entry {
  board: number[];
  defaultSide: PieceColor;
  headers: Record<string, string>;
  result: GameResult;
  intro: string;
  steps: Step[];
}

// Some books use a record with no moves for a chapter or an illustrated note.
// Require explicit wording about the missing general so a damaged position
// cannot silently become a diagram. Keep its pieces in ICCS coordinates.
function sectionNote({ headers, intro, defaultSide }: Entry, pieces: Piece[]) {
  if (!headers.Title.trim() && !intro.trim()) return;
  const title = [headers.Title, headers.Event].filter(Boolean).join(' · ');
  if (!pieces.length) return ['【棋库章节】' + title, intro].filter(Boolean).join('\n');
  const kings = pieces.filter(piece => piece.kind === 'king');
  if (kings.length !== 1) return;
  const missing = kings[0].color === 'red' ? /[无無](?:黑[将將]|[将將]棋)/ : /[无無](?:[红紅][帅帥]|[帅帥]棋)/;
  if (!missing.test(headers.Title) && !missing.test(intro)) return;
  const placement = pieces.map(({ color, kind, at }) =>
    `${color === 'red' ? '红' : '黑'}${PIECE_LABEL[color][kind]} ${'ABCDEFGHI'[at.col]}${9 - at.row}`);
  const diagram = `${defaultSide === 'red' ? '红' : '黑'}先 · ${placement.join('、')}`;
  return ['【棋库图例】' + title, diagram, intro].filter(Boolean).join('\n');
}

function buildGame(index: number, entry: Entry, sectionNotes: string[]): CblGame | string {
  const { board, defaultSide, headers, result, intro, steps } = entry;
  const setup = Array.from({ length: 10 }, (_, row) =>
    board.slice(row * 9, row * 9 + 9).map(piece => piece.toString(16)).join('')).join('/');
  const pieces = decodeSetup(setup);
  if (!steps.length) {
    const note = sectionNote(entry, pieces);
    if (note) return note;
  }
  const firstPiece = steps.length ? board[steps[0].from] : 0;
  const initialTurn = firstPiece ? (firstPiece < 8 ? 'red' : 'black') : defaultSide;
  validateSetup(pieces, initialTurn);
  const rules = setup.split('/').reverse().map(row => Array.from(row, ch => parseInt(ch, 16)));
  const moves: RecordMove[] = [], variations: RecordVariation[] = [];
  const openingNote = [...sectionNotes, intro].filter(Boolean).join('\n\n');
  const annotations: Annotations = openingNote ? { 0: openingNote } : {};
  const path: { line: number; from: number; to: number; captured: number }[] = [];
  for (const { depth, from, to, note } of steps) {
    if (depth < 1 || depth > maxDepth || depth > path.length + 1) damaged('着法树层次无效');
    const branch = depth <= path.length;
    while (path.length >= depth) {
      const previous = path.pop()!;
      rules[9 - Math.floor(previous.from / 9)][previous.from % 9] =
        rules[9 - Math.floor(previous.to / 9)][previous.to % 9];
      rules[9 - Math.floor(previous.to / 9)][previous.to % 9] = previous.captured;
    }
    let line = path[path.length - 1]?.line ?? -1;
    if (branch) {
      variations.push({ parent: line, start: depth - 1, moves: [] });
      line = variations.length - 1;
    }
    const x = from % 9, y = Math.floor(from / 9), tx = to % 9, ty = Math.floor(to / 9);
    const piece = rules[9 - y][x], captured = rules[9 - ty][tx];
    const red = (depth % 2 === 1) === (initialTurn === 'red');
    if (!piece || (piece < 8) !== red || !canMove(rules, 9 - y, x, 9 - ty, tx)) {
      damaged(`第 ${index + 1} 局${line < 0 ? '主线' : '变着'}第 ${depth} 手不合法`);
    }
    const current = line < 0 ? moves : variations[line].moves;
    if (branch) variations[line].firstMoveName = moveToString({ fx: x, fy: y, tx, ty, piece });
    current.push([red ? 'red' : 'black', x, y, tx, ty]);
    if (note) (line < 0 ? annotations : (variations[line].annotations ??= {}))[current.length] = note;
    path.push({ line, from, to, captured });
    rules[9 - ty][tx] = piece;
    rules[9 - y][x] = 0;
  }
  const title = headers.Title || headers.Event || `第 ${index + 1} 局`;
  const record: GameRecord = {
    format: 'xiangqi-record', version: 1, setup, initialTurn, cursor: 0,
    turn: moves.length % 2 ? (initialTurn === 'red' ? 'black' : 'red') : initialTurn,
    moves, annotations, result, pgnHeaders: Object.fromEntries(Object.entries(headers).filter(([, value]) => value)),
    ...(variations.length ? { variations } : {}),
  };
  const body = JSON.stringify(record);
  if (body.length > maxRecordChars) damaged(`第 ${index + 1} 局超过单盘棋谱容量`);
  return { title, result, plies: moves.length, body };
}

function packedSquare(value: number) {
  const col = value >> 4, row = value & 15;
  if (col > 8 || row > 9) damaged('棋子坐标无效');
  return row * 9 + col;
}

function legacyIntro(text: string) {
  const note = text.replace(/\|\||\r\n?/g, '\n');
  // CCBridge headings can contain nested styling tags. Annotations are plain
  // text, so leave unrelated bracketed notation and ordinary notes alone.
  if (!/\[(?:center|color=[a-z]+)\]/i.test(note)) return note;
  return note.replace(/\[(?:color=[a-z]+|\/color|\/?(?:center|big|b))\]/gi, '').trim();
}

function legacyGame(bytes: Uint8Array, index: number): Entry {
  if (bytes.length > maxRecordChars * 4) damaged(`第 ${index + 1} 局超过单盘棋谱容量`);
  const reader = new Reader(bytes);
  const board: number[] = Array(90).fill(0);
  const positions = reader.take(32);
  const pieceOrder = [1, 2, 3, 4, 5, 4, 3, 2, 1, 6, 6, 7, 7, 7, 7, 7];
  for (const [i, value] of positions.entries()) {
    if (value === 0 || value === 255) continue;
    if ((value >> 4) < 1 || (value & 15) < 1) damaged('起始坐标无效');
    const square = packedSquare(value - 0x11);
    if (board[square]) damaged('起始局面有重叠棋子');
    board[square] = pieceOrder[i % 16] + (i >= 16 ? 7 : 0);
  }
  const side = reader.uint32();
  const Event = reader.string();
  reader.uint32();
  const headers: Record<string, string> = { Event };
  for (const key of ['Title', 'Round', 'Group', 'Site', 'Date', 'Red', 'Black']) headers[key] = reader.string();
  const result = results[reader.uint32()] ?? '*';
  for (const key of ['RedTeam', 'BlackTeam', 'Annotator', 'Author']) headers[key] = reader.string();
  const intro = legacyIntro(reader.string());
  reader.take(39); // record flags and two fixed-width timestamps
  const count = reader.uint32();
  if (count > maxRecordChars / 6) damaged('单盘着法过多');
  const nodes = reader.take(count * 6);
  // The comments section has a GBK line for every move in serialization
  // order. Blank lines occupy a slot, and "||" denotes a line break inside it.
  const comments = decodeText(reader.take(bytes.length - reader.position), gbk).split(/\r\n|\n/);
  if (comments[comments.length - 1] === '') comments.pop();
  if (comments.length && comments.length !== count) damaged('注解条数与着法不一致');
  const steps: Step[] = [];
  for (let i = 0; i < count; i++) {
    const p = i * 6;
    steps.push({ depth: nodes[p] + 256 * nodes[p + 1], from: packedSquare(nodes[p + 2]),
      to: packedSquare(nodes[p + 3]), note: comments[i]?.replace(/\|\|/g, '\n') ?? '' });
  }
  return { board, defaultSide: side === 2 ? 'black' : 'red', headers, result, intro, steps };
}

function legacyLibrary(bytes: Uint8Array) {
  const file = new Reader(bytes);
  file.take(8);
  if (file.uint32() !== 0x15) damaged('棋库版本暂不支持');
  const compression = file.uint32(), size = file.uint32();
  const payload = file.take(bytes.length - file.position);
  // Legacy writers use both 1 and 3 for a zlib stream with an Adler-32 trailer.
  if (compression !== 0 && compression !== 1 && compression !== 3) damaged('压缩方式暂不支持');
  const data = compression ? unpack(payload, size) : payload;
  if (data.length !== size) damaged('棋库长度错误');
  const reader = new Reader(data);
  const title = reader.string();
  for (let i = 0; i < 4; i++) reader.string(); // library description and authorship
  reader.take(38);
  const count = reader.uint32();
  const libraryIntro = legacyIntro(reader.string());
  if (!count || count > data.length / 80) damaged('棋局数量无效');
  const book = buildLibrary(title, count, i => {
    const sizeWithLength = reader.uint32();
    return legacyGame(reader.take(sizeWithLength - 4), i);
  }, libraryIntro);
  if (reader.position !== data.length) damaged('棋库末尾有未读取的数据');
  return book;
}

function wideText(bytes: Uint8Array, offset: number, length: number) {
  if (length % 2 || offset + length > bytes.length) damaged('UTF-16 字段长度无效');
  let end = offset;
  while (end < offset + length && (bytes[end] || bytes[end + 1])) end += 2;
  return decodeText(bytes.subarray(offset, end), utf16);
}

function modernGame(bytes: Uint8Array): Entry {
  const version = bytes[19];
  if (version !== 1 && version !== 2) damaged('内含不支持的 CBR 版本');
  const v2 = version === 2;
  const origin = v2 ? 2112 : 1856;
  const reader = new Reader(bytes);
  reader.take(origin + 102);
  const headers: Record<string, string> = {};
  for (const [key, offset, size] of [
    ['Title', v2 ? 180 : 52, 128], ['Event', v2 ? 692 : 564, 64], ['Round', v2 ? 756 : 628, 64],
    ['Date', v2 ? 884 : 756, 64], ['Site', v2 ? 948 : 820, 64], ['Red', v2 ? 1076 : 948, 64],
    ['RedTeam', v2 ? 1140 : 1012, 64], ['Black', v2 ? 1300 : 1172, 64], ['BlackTeam', v2 ? 1364 : 1236, 64],
    ['Annotator', v2 ? 1652 : 1396, 64], ['Author', v2 ? 1780 : 1524, 64],
  ] as const) headers[key] = wideText(bytes, offset, size);
  const board = Array.from(bytes.subarray(origin + 8, origin + 98), value => {
    if (value === 0 || value === 1) return 0;
    if (value >= 17 && value <= 23) return value - 16;
    if (value >= 33 && value <= 39) return value - 25;
    return damaged('起始棋子无效');
  });
  const steps: Step[] = [], siblings: number[] = [];
  let depth = 0, intro = '';
  for (;;) {
    const [flags, , from, to] = reader.take(4);
    if (flags > 7) damaged('着法标记无效');
    let note = '';
    if (flags & 4) {
      const body = reader.take(reader.uint32());
      note = wideText(body, 0, body.length).replace(/\r\n?/g, '\n');
    }
    if (depth === 0) {
      if (from !== to || (flags & 2)) damaged('起始节点无效');
      intro = note;
    } else {
      const a = v2 ? from : packedSquare(from), b = v2 ? to : packedSquare(to);
      if (a >= 90 || b >= 90 || a === b) damaged('着法坐标无效');
      steps.push({ depth, from: a, to: b, note });
      if (steps.length > maxRecordChars / 6 || depth > maxDepth) damaged('单盘着法过多');
    }
    if (flags & 2) siblings.push(depth);
    if (!(flags & 1)) depth++;
    else if (siblings.length) depth = siblings.pop()!;
    else break; // Archive index data may follow the complete record tree.
  }
  return { board, defaultSide: bytes[origin] === 2 ? 'black' : 'red', headers,
    result: results[bytes[v2 ? 2076 : 1820]] ?? '*', intro, steps };
}

// V3 reserves 276 bytes per catalogue slot. Entries refer to a CBR by its
// GUID. Freed slots and replaced records can still have intact bodies on disk.
function indexedRecords(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const slots = view.getUint32(60, true), table = 66624, block = 4096;
  const data = table + slots * 276;
  if (!slots || data > bytes.length || (bytes.length - data) % block) damaged('棋库索引不完整');
  const addresses = new Map<string, number>();
  for (let offset = data; offset < bytes.length; offset += block) {
    if (!hasSignature(bytes, offset, 'CCBridge Record')) continue;
    const i = offset + 20;
    const id = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15]
      .map(n => bytes[i + n].toString(16).padStart(2, '0')).join('');
    addresses.set(id, offset);
  }
  const entries: { order: number; bytes: Uint8Array }[] = [];
  for (let i = 0; i < slots; i++) {
    const pos = table + i * 276;
    if (!(view.getUint32(pos, true) & 2)) continue;
    const id = wideText(bytes, pos + 20, 80).replace(/[{}-]/g, '').toLowerCase();
    const offset = addresses.get(id), length = view.getUint32(pos + 12, true);
    if (offset === undefined || !length || offset + length > bytes.length) damaged('棋局索引指向无效数据');
    entries.push({ order: view.getUint32(pos + 4, true), bytes: bytes.subarray(offset, offset + length) });
  }
  return entries.sort((a, b) => a.order - b.order).map(entry => entry.bytes);
}

function modernLibrary(bytes: Uint8Array) {
  const title = wideText(bytes, 64, 512);
  if (bytes[16] !== 3) damaged('棋库版本暂不支持');
  const records = indexedRecords(bytes);
  return buildLibrary(title, records.length, i => modernGame(records[i]));
}

function buildLibrary(title: string, count: number, read: (index: number) => Entry, libraryIntro = '') {
  const games: CblGame[] = [];
  const pending = libraryIntro ? ['【棋库简介】\n' + libraryIntro] : [];
  let sections = 0, pendingChars = libraryIntro.length;
  for (let i = 0; i < count; i++) {
    const game = buildGame(games.length, read(i), pending);
    if (typeof game === 'string') {
      pendingChars += game.length;
      if (pendingChars > maxRecordChars) damaged('章节说明超过单盘棋谱容量');
      pending.push(game);
      sections++;
    } else {
      games.push(game);
      pending.length = 0;
      pendingChars = 0;
    }
  }
  if (!games.length) damaged('棋库里没有可复盘的对局');
  if (pending.length) {
    const game = games[games.length - 1];
    const record: GameRecord = JSON.parse(game.body);
    const notes = record.annotations ??= {};
    notes[game.plies] = [notes[game.plies], ...pending].filter(Boolean).join('\n\n');
    game.body = JSON.stringify(record);
    if (game.body.length > maxRecordChars) damaged('末局注解超过单盘棋谱容量');
  }
  return { title, games, sections };
}

export function decodeCbl(bytes: Uint8Array): { title: string; games: CblGame[]; sections?: number } {
  if (bytes.byteLength > maxCblBytes) damaged('棋库超过 32 MB');
  if (hasSignature(bytes, 0, 'CCBridgeLibrary')) return modernLibrary(bytes);
  if (hasSignature(bytes, 0, 'CCBridge')) return legacyLibrary(bytes);
  return damaged('文件格式无法识别');
}
