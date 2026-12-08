import type { PieceColor } from './types';

export type Annotations = Record<number, string>;
export type GameResult = '*' | '1-0' | '0-1' | '1/2-1/2';
export type RecordMove = [PieceColor, number, number, number, number];
export interface RecordVariation {
  /** Index of the parent variation, or -1 for the main line. */
  parent: number;
  /** Number of plies shared with the parent from the initial position. */
  start: number;
  moves: RecordMove[];
  firstMoveName?: string;
  /** A line created by the player during review; its leaf can be extended. */
  study?: boolean;
  /** Keys are relative to this variation's first move (1). */
  annotations?: Annotations;
}
export interface GameRecord {
  format: 'xiangqi-record';
  version: 1;
  setup?: string;
  selfplayOpening?: string | null;
  initialTurn?: PieceColor;
  turn: PieceColor;
  cursor: number;
  moves: RecordMove[];
  annotations?: Annotations;
  variations?: RecordVariation[];
  /** Position explicitly saved for the next review. -1 denotes the main line. */
  reviewPosition?: {lineIndex: number; ply: number};
  result?: GameResult;
  pgnHeaders?: Record<string, string>;
  learning?: { result?: GameResult };
}

const initialBoard = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';
const fenPieces = '0RNBAKCPrnbakcp';
const files = 'ABCDEFGHI';
const results = ['*', '1-0', '0-1', '1/2-1/2'];
export const maxRecordChars = 512000;
const maxPlies = 4096;

function opposite(side: PieceColor): PieceColor {
  return side === 'red' ? 'black' : 'red';
}

function validateAnnotations(value: unknown, plies: number): Annotations {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('棋谱注解格式无效');
  for (const [key, note] of Object.entries(value)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) > plies || typeof note !== 'string') throw Error('棋谱注解手数或内容无效');
  }
  return value as Annotations;
}

export function readFen(fen: string) {
  const [placement, side, , , , fullmove] = fen.trim().split(/\s+/);
  if (!['w', 'r', 'b'].includes(side)) throw Error('FEN 先行方无效');
  const rows = placement.split('/').map(row => {
    if (!/^[1-9rnbheakcp]+$/i.test(row)) throw Error('FEN 棋子无效');
    return Array.from(row, ch => {
      if (/[1-9]/.test(ch)) return '0'.repeat(Number(ch));
      const standard = ({ h: 'n', H: 'N', e: 'b', E: 'B' } as Record<string, string>)[ch] ?? ch;
      return fenPieces.indexOf(standard).toString(16);
    }).join('');
  });
  if (rows.length !== 10 || rows.some(row => row.length !== 9)) throw Error('FEN 需要十行九列');
  const round = Number(fullmove ?? 1);
  if (!Number.isSafeInteger(round) || round < 1) throw Error('FEN 回合数无效');
  return { board: rows.join('/'), side: (side === 'b' ? 'black' : 'red') as PieceColor, round };
}

export function writeFen(board: string, side: PieceColor, round: number, quietPlies = 0) {
  if (!/^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/.test(board)) throw Error('起始棋盘格式无效');
  const rows = board.split('/').map(row => Array.from(row, ch => fenPieces[parseInt(ch, 16)]).join('')
    .replace(/0+/g, zeros => String(zeros.length)));
  return `${rows.join('/')} ${side === 'red' ? 'w' : 'b'} - - ${quietPlies} ${round}`;
}

// Chinese Chess PGN uses ICCS squares A0..I9, seen from Red's baseline.
// Parse the main line only. Reject variations explicitly so importing cannot
// silently discard a user's analysis.
function readPgn(text: string): GameRecord {
  const headers: Record<string, string> = Object.create(null);
  const tag = /\s*\[([A-Za-z][\w]*)\s+"((?:\\["\\]|[^"\\\r\n])*)"\s*\]/y;
  let offset = 0;
  while (true) {
    tag.lastIndex = offset;
    const match = tag.exec(text);
    if (!match) break;
    headers[match[1]] = match[2].replace(/\\(["\\])/g, '$1');
    offset = tag.lastIndex;
  }
  if (headers.SetUp === '1' && !headers.FEN) throw Error('自定义起局缺少 FEN');
  if (headers.Result && !results.includes(headers.Result)) throw Error('PGN 对局结果无效');
  const origin = headers.FEN ? readFen(headers.FEN) : { board: initialBoard, side: 'red' as const, round: 1 };
  const moves: RecordMove[] = [];
  const annotations: Annotations = {};
  let side = origin.side;
  let result: GameResult | undefined;
  let sawMoveText = false;
  const tokens = /\s+|\{([^}]*)\}|;([^\r\n]*)|\d+\.(?:\.\.)?|\$\d+|1\/2-1\/2|1-0|0-1|\*|([a-i])([0-9])[-x]?([a-i])([0-9])|--|[+#?!]+/iy;
  while (offset < text.length) {
    tokens.lastIndex = offset;
    const match = tokens.exec(text);
    if (!match) {
      if (text[offset] === '(') throw Error('此 PGN 包含变着，请先导出主线');
      throw Error('无法读取 PGN，请使用 ICCS 坐标着法（例如 H2-E2）');
    }
    offset = tokens.lastIndex;
    const token = match[0];
    if (match[1] !== undefined || match[2] !== undefined) {
      const note = (match[1] ?? match[2]).replace(/\r\n?/g, '\n');
      const ply = moves.length;
      annotations[ply] = annotations[ply] === undefined ? note : annotations[ply] + '\n' + note;
    } else if (results.includes(token)) {
      if (result) throw Error('每次只能导入一局 PGN');
      result = token as GameResult;
      sawMoveText = true;
    } else if (match[3] || token === '--') {
      if (result) throw Error('PGN 结果标记后仍有着法');
      if (match[3]) {
        moves.push([side, files.indexOf(match[3].toUpperCase()), 9 - Number(match[4]),
          files.indexOf(match[5].toUpperCase()), 9 - Number(match[6])]);
        if (moves.length > maxPlies) throw Error('棋谱步数过多');
      }
      side = opposite(side);
      sawMoveText = true;
    }
  }
  if (!sawMoveText && !Object.keys(headers).length) throw Error('棋谱为空或格式无效');
  if (headers.Result && result && headers.Result !== result) throw Error('PGN 标头与着法区的对局结果不一致');
  return { format: 'xiangqi-record', version: 1, ...(headers.FEN ? { setup: origin.board } : {}),
    initialTurn: origin.side, turn: side, moves, annotations, cursor: 0, pgnHeaders: headers,
    result: result ?? (headers.Result || '*') as GameResult };
}

function readJson(text: string): GameRecord {
  let data: GameRecord;
  try { data = JSON.parse(text); } catch { throw Error('棋谱不是有效的 JSON 文件'); }
  if (data?.format !== 'xiangqi-record' || data.version !== 1 || !Array.isArray(data.moves) ||
    data.moves.length > maxPlies || !['red','black'].includes(data.turn) || !Number.isInteger(data.cursor) ||
    data.cursor < 0 || data.cursor > data.moves.length) throw Error('棋谱格式或步数无效');
  validateAnnotations(data.annotations, data.moves.length);
  if (data.variations !== undefined) {
    if (!Array.isArray(data.variations)) throw Error('棋谱变着格式无效');
    for (const [index, line] of data.variations.entries()) {
      if (!line || !Number.isInteger(line.parent) || line.parent < -1 || line.parent >= index ||
          !Number.isInteger(line.start) || line.start < 0 || !Array.isArray(line.moves) || !line.moves.length ||
          line.start + line.moves.length > maxPlies ||
          (line.firstMoveName !== undefined && typeof line.firstMoveName !== 'string') ||
          (line.study !== undefined && typeof line.study !== 'boolean')) throw Error('棋谱变着格式无效');
      const parent = data.variations[line.parent];
      const parentLength = parent ? parent.start + parent.moves.length : data.moves.length;
      if (line.start > parentLength || (line.start === parentLength && !line.study) ||
          (parent && line.start <= parent.start)) throw Error('棋谱变着分叉位置无效');
      const notes = validateAnnotations(line.annotations, line.moves.length);
      if (notes[0] !== undefined) throw Error('变着注解应对应分支着法');
    }
  }
  if (data.pgnHeaders !== undefined && (!data.pgnHeaders || typeof data.pgnHeaders !== 'object' ||
    Array.isArray(data.pgnHeaders) || Object.values(data.pgnHeaders).some(value => typeof value !== 'string'))) {
    throw Error('PGN 标头无效');
  }
  const result = data.result ?? data.learning?.result;
  if (result !== undefined && !results.includes(result)) throw Error('棋谱结果无效');
  return { ...data, result };
}

export function parseRecordText(text: string): GameRecord {
  if (text.length > maxRecordChars) throw Error('棋谱文件过大');
  const content = text.trim();
  // A PGN can start with a braced comment and have no headers.
  return /^\{\s*(?:"[^"]+"\s*:|\}\s*$)/.test(content) ? readJson(content) : readPgn(content);
}

export function getReviewPosition(record: GameRecord) {
  const position = record.reviewPosition;
  if (position && Number.isInteger(position.lineIndex) && Number.isInteger(position.ply) && position.ply >= 0) {
    const line = record.variations?.[position.lineIndex];
    const end = position.lineIndex === -1 ? record.moves.length : line ? line.start + line.moves.length : -1;
    if (position.ply <= end) return {lineIndex: position.lineIndex, ply: position.ply};
  }
  return {lineIndex: -1, ply: 0};
}

export function recordLine(record: GameRecord, index: number): GameRecord {
  if (index === -1) return record;
  const branches = record.variations ?? [];
  if (!branches[index]) throw Error('找不到棋谱变着');
  const chain: RecordVariation[] = [];
  for (let i = index; i !== -1; i = branches[i].parent) chain.push(branches[i]);
  let start = 0, moves = record.moves, notes = record.annotations;
  const line: RecordMove[] = [];
  const annotations: Annotations = {};
  function append(end: number) {
    for (let i = 0; i < end - start; i++) {
      line.push(moves[i]);
      if (notes?.[i + 1] !== undefined) annotations[start + i + 1] = notes[i + 1];
    }
  }
  if (notes?.[0] !== undefined) annotations[0] = notes[0];
  for (const branch of chain.reverse()) {
    append(branch.start);
    start = branch.start;
    moves = branch.moves;
    notes = branch.annotations;
  }
  append(start + moves.length);
  return { ...record, variations: undefined, reviewPosition: undefined, moves: line, annotations, cursor: 0,
    turn: opposite(line[line.length - 1][0]), result: '*' };
}

/** Remove a variation and its descendants, returning the position before its first move. */
export function deleteRecordVariation(record: GameRecord, lineIndex: number) {
  if (lineIndex === -1) throw Error('主线不能删除');
  const lines = record.variations ?? [];
  const selected = lines[lineIndex];
  if (!Number.isInteger(lineIndex) || !selected) throw Error('找不到棋谱变着');

  // Parents precede children in the record, even when siblings and their
  // descendants are interleaved. Only surviving parents receive a new index.
  const indices = new Map<number, number>([[-1, -1]]);
  const variations: RecordVariation[] = [];
  for (const [index, line] of lines.entries()) {
    const parent = indices.get(line.parent);
    if (index === lineIndex || parent === undefined) continue;
    indices.set(index, variations.length);
    variations.push(parent === line.parent ? line : { ...line, parent });
  }
  // All ancestors precede the first removed index, so the parent keeps its id.
  const fork = {lineIndex: selected.parent, ply: selected.start};
  const updated = { ...record, variations: variations.length ? variations : undefined };
  if (record.reviewPosition !== undefined) {
    const saved = getReviewPosition(record);
    const remaining = indices.get(saved.lineIndex);
    updated.reviewPosition = remaining === undefined ? fork : {lineIndex: remaining, ply: saved.ply};
  }
  return {record: updated, ...fork, removedCount: lines.length - variations.length};
}

/** Record a legal move selected on the review board without changing its source game. */
export function applyStudyMove(record: GameRecord, lineIndex: number, cursor: number, move: RecordMove, firstMoveName: string) {
  const lines = record.variations ?? [];
  const selected = lines[lineIndex];
  if (lineIndex !== -1 && !selected) throw Error('找不到棋谱变着');
  const end = selected ? selected.start + selected.moves.length : record.moves.length;
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > end) throw Error('推演位置无效');
  const ply = cursor + 1;
  if (ply > maxPlies) throw Error('推演超过棋谱步数上限');

  // Rewinding a nested variation can put the actual position on an ancestor.
  // While traversing a shared prefix, retain the selected future continuation
  // if the user plays its recorded move.
  let following = lineIndex;
  while (following >= 0 && lines[following].start > cursor) following = lines[following].parent;
  const atFork = following >= 0 && lines[following].start === cursor;
  const ownerIndex = atFork ? lines[following].parent : following;
  const owner = lines[ownerIndex];
  const offset = cursor - (owner?.start ?? 0);
  const moves = owner?.moves ?? record.moves;
  if (atFork && sameMove(move, lines[following].moves[0])) return {record, lineIndex, ply};
  if (sameMove(move, moves[offset])) return {record, lineIndex: atFork ? ownerIndex : lineIndex, ply};
  const existing = lines.findIndex(line => line.parent === ownerIndex && line.start === cursor && sameMove(move, line.moves[0]));
  if (existing !== -1) return {record, lineIndex: existing, ply};

  const variations = [...lines];
  let nextLine = ownerIndex;
  if (owner?.study && offset === moves.length) {
    variations[ownerIndex] = {...owner, moves: [...moves, move]};
  } else {
    nextLine = variations.length;
    variations.push({ parent: ownerIndex, start: cursor, study: true, moves: [move], firstMoveName });
  }
  const updated = {...record, variations};
  if (JSON.stringify(updated).length > maxRecordChars) throw Error('推演超出棋谱容量');
  return {record: updated, lineIndex: nextLine, ply};
}

function sameMove(a: RecordMove, b?: RecordMove) {
  return Array.isArray(a) && a.length === 5 && a.every((value, i) => value === b?.[i]);
}

/**
 * Keep archived studies when re-saving a linear live-game snapshot. A null
 * result asks storage to preserve the previous score as a separate record.
 */
export function mergeStudySnapshot(existingBody: string, liveBody: string): string | null {
  const old = parseRecordText(existingBody);
  const notes = old.annotations ?? {};
  const lines = old.variations ?? [];
  // A linear live game owns its notes, including explicit deletions.
  if (!lines.length && old.reviewPosition === undefined) return liveBody;
  const live = parseRecordText(liveBody);
  const firstSide = (r: GameRecord) => r.initialTurn ?? r.moves[0]?.[0] ?? r.turn;
  if (live.variations?.length || (old.setup ?? initialBoard) !== (live.setup ?? initialBoard) ||
    firstSide(old) !== firstSide(live)) return lines.length ? null : liveBody;
  let shared = 0;
  while (shared < old.moves.length && sameMove(old.moves[shared], live.moves[shared])) shared++;
  // A branch starting at the fork itself still has a valid shared origin.
  // If the game now plays that branch, keep its distinct notes and subtree
  // together in the old score instead of displaying two identical choices.
  for (const line of lines) {
    if (line.parent !== -1) continue;
    if (line.start > shared || (line.start === live.moves.length && !line.study) ||
        sameMove(line.moves[0], live.moves[line.start])) return null;
  }
  const updated = {...live};
  if (lines.length) {
    for (const [key, value] of Object.entries(notes)) {
      const ply = Number(key);
      if (ply > shared || (live.annotations?.[ply] !== undefined && live.annotations[ply] !== value)) return null;
    }
    updated.variations = lines;
    updated.annotations = {...notes, ...live.annotations};
  }
  if (old.reviewPosition !== undefined) {
    const saved = getReviewPosition(old);
    updated.reviewPosition = saved.lineIndex === -1 ? {...saved, ply: Math.min(shared, saved.ply)} : saved;
  }
  const combined = JSON.stringify(updated);
  return combined.length <= maxRecordChars ? combined : null;
}

export function withRecordAnnotation(body: string, ply: number, note: string, lineIndex = -1): string {
  const record = parseRecordText(body);
  let branch = record.variations?.[lineIndex];
  if (lineIndex !== -1 && !branch) throw Error('找不到棋谱变着');
  if (!Number.isInteger(ply) || ply < 0 || ply > (branch ? branch.start + branch.moves.length : record.moves.length)) {
    throw Error('注解手数无效');
  }
  // A note before a fork belongs to the shared position in its ancestor.
  while (branch && ply <= branch.start) branch = record.variations?.[branch.parent];
  const owner = branch ?? record;
  owner.annotations = updatedAnnotations(owner.annotations ?? {}, ply - (branch?.start ?? 0), note);
  const updated = JSON.stringify(record);
  if (updated.length > maxRecordChars) throw Error('棋谱注解超出容量');
  return updated;
}

export function updatedAnnotations(previous: Annotations, ply: number, note: string): Annotations {
  const annotations = { ...previous };
  if (note.trim()) annotations[ply] = note;
  else delete annotations[ply];
  return annotations;
}

function writeComment(note: string): string {
  // A closing brace cannot be escaped in PGN braced comments. Line comments
  // preserve arbitrary braces and line breaks for these annotations.
  return /[{}]/.test(note) ? note.split(/\r\n?|\n/).map(line => ';' + line).join('\n') + '\n' : '{' + note + '}';
}

export function exportPgn(body: string, title?: string): string {
  // Arena JSON can contain a large training timeline unrelated to the record.
  const data = readJson(body.trim());
  const first = data.initialTurn ?? data.moves[0]?.[0] ?? data.turn;
  const result = data.result ?? '*';
  const headers = data.pgnHeaders ?? {};
  const round = headers.FEN ? readFen(headers.FEN).round : 1;
  const tags: Record<string, string> = { Game: 'Chinese Chess', Event: title || headers.Event || '象棋对局',
    Format: 'ICCS', Result: result };
  for (const key of ['Site','Date','Round','Red','Black']) if (headers[key]) tags[key] = headers[key];
  if (data.setup || first === 'black' || round !== 1) {
    tags.SetUp = '1';
    tags.FEN = writeFen(data.setup ?? initialBoard, first, round);
  }
  const lines = Object.entries(tags).map(([key, value]) =>
    `[${key} "${value.replace(/[\r\n]+/g, ' ').replace(/(["\\])/g, '\\$1')}"]`);
  lines.push('');
  const notes = data.annotations ?? {};
  if (notes[0]) lines.push(writeComment(notes[0]));
  let side = first;
  let number = round;
  let appendReply = false;
  function emit(move: string, note?: string) {
    const token = move + (note ? ' ' + writeComment(note) : '');
    if (side === 'black' && appendReply) lines[lines.length-1] += ' ' + token;
    else lines.push(`${number}${side === 'red' ? '.' : '...'} ${token}`);
    appendReply = side === 'red' && !note;
    if (side === 'black') number++;
    side = opposite(side);
  }
  for (const [index, entry] of data.moves.entries()) {
    if (!Array.isArray(entry) || entry.length !== 5) throw Error(`第 ${index+1} 手无效`);
    const [mover, x, y, tx, ty] = entry;
    if (!['red','black'].includes(mover) || ![x,tx].every(n => Number.isInteger(n) && n >= 0 && n < 9) ||
      ![y,ty].every(n => Number.isInteger(n) && n >= 0 && n < 10)) throw Error(`第 ${index+1} 手无效`);
    // The app permits changing the side to move in the middle of a study.
    // Use the common PGN null-move extension for that skipped turn only.
    if (mover !== side) emit('--');
    emit(`${files[x]}${9-y}-${files[tx]}${9-ty}`, notes[index+1]);
  }
  if (side !== data.turn) emit('--');
  lines.push(result);
  return lines.join('\n') + '\n';
}
