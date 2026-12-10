import { canMove } from './engine/ChessPieceRule.js';
import { moveKey } from './engine/repetition.js';
import { writeFen } from './fen.js';
import type { PieceColor } from './types';

type Phase = 'opening' | 'endgame';
type Transport = 'https' | 'http';
type BookResponse = Pick<Response, 'ok' | 'status' | 'redirected' | 'headers' | 'body'>;
type BookFetch = (url: URL, options: { method: 'GET'; redirect: 'error'; credentials: 'omit'; signal?: AbortSignal }) => Promise<BookResponse>;
type BookMove = { move: string; book: 'chessdb-opening' | 'chessdb-endgame'; elapsedMs: number };
type PhaseInput = { board: string | number[][]; ply?: number; book?: boolean; opening?: boolean; endgame?: boolean };
type Query = { phase: Phase; board: string; turn: PieceColor; banned?: number[]; signal?: AbortSignal;
  transport?: Transport; onUnavailable?: () => void };
type LookupInput = PhaseInput & { board: string; turn: PieceColor; banned?: number[]; signal?: AbortSignal;
  reversible?: { origin: string; first: PieceColor; moves: string[] }; budget: number;
  allowed: (move: string, signal: AbortSignal) => boolean | Promise<boolean> };

const boardPattern = /^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/;
const files = 'abcdefghi';
const maxReplyBytes = 2048;

function boardRows(board: PhaseInput['board']) {
  if (typeof board === 'string') {
    if (board.length !== 99 || !boardPattern.test(board)) return null;
    return board.split('/').map(row => Array.from(row, piece => parseInt(piece, 16)));
  }
  if (!Array.isArray(board) || board.length !== 10) return null;
  for (const row of board) {
    if (!Array.isArray(row) || row.length !== 9) return null;
    for (const piece of row) if (!Number.isInteger(piece) || piece < 0 || piece > 14) return null;
  }
  return board;
}

export function cloudBookPhase(input: PhaseInput): Phase | null {
  if (!input || input.book === false) return null;
  const rows = boardRows(input.board);
  if (!rows) return null;
  const pieces = rows.flat().filter(Boolean);
  if (pieces.length <= 4 || !pieces.includes(5) || !pieces.includes(12)) return null;
  const majors = pieces.filter(piece => [1, 2, 6, 8, 9, 13].includes(piece)).length;
  if (majors < 6) return input.endgame === false ? null : 'endgame';
  const ply = input.ply;
  return input.opening !== false && typeof ply === 'number' && Number.isInteger(ply) && ply >= 0 && ply <= 14 ? 'opening' : null;
}

function iccsSquare(square: number) {
  return files[square % 9] + (9 - Math.floor(square / 9));
}

async function readReply(response: BookResponse) {
  if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > maxReplyBytes) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (text.length + value.byteLength > maxReplyBytes || value.some(byte => byte > 127)) {
        await reader.cancel();
        return null;
      }
      text += String.fromCharCode(...value);
    }
  } finally {
    reader.releaseLock();
  }
  text = text.trim();
  // Live ChessDB replies terminate their token with a NUL byte.
  return text.endsWith('\0') ? text.slice(0, -1).trimEnd() : text;
}

export async function queryCloudBook({ phase, board, turn, banned = [], signal, transport = 'https', onUnavailable }: Query,
  fetchImpl: BookFetch = fetch): Promise<string | null> {
  if (!['opening', 'endgame'].includes(phase) || !['red', 'black'].includes(turn) ||
      !['https', 'http'].includes(transport) || typeof board !== 'string' || !Array.isArray(banned) ||
      !banned.every(key => Number.isInteger(key) && key >= 0 && key < 8100)) return null;
  const rows = boardRows(board);
  if (!rows || signal?.aborted) return null;
  const url = new URL(transport + '://www.chessdb.cn/chessdb.php');
  url.searchParams.set('action', 'querybest');
  url.searchParams.set('learn', '0');
  url.searchParams.set('board', writeFen(board, turn, 1).split(' ', 2).join(' '));
  if (phase === 'endgame') {
    url.searchParams.set('endgame', '1');
    url.searchParams.set('egtbmetric', 'dtm');
  }
  if (banned.length) url.searchParams.set('ban', banned.map(key =>
    'move:' + iccsSquare(Math.floor(key / 90)) + iccsSquare(key % 90)).join('|'));
  let response, text;
  try {
    response = await fetchImpl(url, { method: 'GET', redirect: 'error', credentials: 'omit', signal });
    text = await readReply(response);
  } catch (error) {
    const unavailable = signal?.aborted ? signal.reason?.name === 'TimeoutError' :
      !(error instanceof Error && error.name === 'AbortError');
    if (unavailable) onUnavailable?.();
    return null;
  }
  if (signal?.aborted) {
    if (signal.reason?.name === 'TimeoutError') onUnavailable?.();
    return null;
  }
  if (response.status === 408 || response.status === 429 || response.status >= 500) {
    onUnavailable?.();
    return null;
  }
  if (!text) return null;
  const match = /^(move|egtb):([a-i])([0-9])([a-i])([0-9])$/.exec(text);
  if (!match || match[1] !== (phase === 'opening' ? 'move' : 'egtb')) return null;
  const fx = files.indexOf(match[2]), fy = 9 - Number(match[3]);
  const tx = files.indexOf(match[4]), ty = 9 - Number(match[5]);
  const piece = rows[fy][fx], target = rows[ty][tx];
  if (!piece || (piece <= 7) !== (turn === 'red') || target === 5 || target === 12 ||
      banned.includes(moveKey(fx, fy, tx, ty)) || !canMove(rows.reverse(), 9 - fy, fx, 9 - ty, tx)) return null;
  return [fx, fy, tx, ty].join('');
}

export function createCloudBookLookup(transport: Transport = 'https', fetchImpl: BookFetch = fetch) {
  if (transport !== 'http' && transport !== 'https') throw Error('Invalid ChessDB transport');
  const cache = new Map<string, { move: string; expires: number }>();
  let retryAfter = 0;
  const unavailable = () => { retryAfter = Date.now() + 30000; };
  return async function lookup(input: LookupInput): Promise<BookMove | null> {
    const { board, turn, banned = [], reversible, budget, signal, allowed } = input;
    const phase = cloudBookPhase(input);
    if (!phase || !reversible || reversible.moves.length >= 59 || !Number.isFinite(budget) || budget <= 0 || signal?.aborted)
      return null;
    const key = [phase, board, turn, ...banned].join(':');
    const cached = cache.get(key);
    let move = cached && cached.expires > Date.now() ? cached.move : null;
    if (!move && Date.now() < retryAfter) return null;
    const started = performance.now();
    const controller = new AbortController();
    let endWait!: (value: null) => void;
    const interrupted = new Promise<null>(resolve => { endWait = resolve; });
    const cancel = () => { controller.abort(); endWait(null); };
    let fetching = !move;
    const timer = setTimeout(() => {
      if (fetching) unavailable();
      cancel();
    }, Math.min(1000, Math.max(1, Math.floor(budget / 5))));
    signal?.addEventListener('abort', cancel, {once:true});
    // A native rule check or fetch implementation can finish after cancellation.
    // The caller must still get its remaining local search budget immediately.
    const check = async (): Promise<BookMove | null> => {
      if (!move) {
        move = await queryCloudBook({phase, board, turn, banned, transport, signal:controller.signal,
          onUnavailable:unavailable}, fetchImpl);
        fetching = false;
        if (!move || controller.signal.aborted) return null;
        if (!cache.has(key) && cache.size >= 512) {
          const oldest = cache.keys().next();
          if (!oldest.done) cache.delete(oldest.value);
        }
        cache.set(key, {move, expires:Date.now()+300000});
      }
      // Only the remote recommendation is cached. Rule history belongs to this request.
      if (await allowed(move, controller.signal) !== true || controller.signal.aborted) return null;
      return {move, book:phase === 'opening' ? 'chessdb-opening' : 'chessdb-endgame',
        elapsedMs:Math.ceil(performance.now()-started)};
    };
    try {
      return await Promise.race([check(), interrupted]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  };
}
