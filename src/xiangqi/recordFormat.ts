import type { PieceColor } from './types';

export type Annotations = Record<number, string>;
export type GameResult = '*' | '1-0' | '0-1' | '1/2-1/2';
type RecordMove = [PieceColor, number, number, number, number];
interface GameRecord {
  format: 'xiangqi-record';
  version: 1;
  setup?: string;
  selfplayOpening?: string | null;
  initialTurn?: PieceColor;
  turn: PieceColor;
  cursor: number;
  moves: RecordMove[];
  annotations?: Annotations;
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

function readFen(fen: string) {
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

function writeFen(board: string, side: PieceColor, round: number) {
  if (!/^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/.test(board)) throw Error('起始棋盘格式无效');
  const rows = board.split('/').map(row => Array.from(row, ch => fenPieces[parseInt(ch, 16)]).join('')
    .replace(/0+/g, zeros => String(zeros.length)));
  return `${rows.join('/')} ${side === 'red' ? 'w' : 'b'} - - 0 ${round}`;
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

export function withRecordAnnotation(body: string, ply: number, note: string): string {
  const record = parseRecordText(body);
  if (!Number.isInteger(ply) || ply < 0 || ply > record.moves.length) throw Error('注解手数无效');
  const annotations = updatedAnnotations(record.annotations ?? {}, ply, note);
  const updated = JSON.stringify({ ...record, annotations });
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
