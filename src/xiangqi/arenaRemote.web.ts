import { applyPoint, newGame, nextRole, type ArenaConfig, type ArenaGame, type Role, type Seat } from './core/arena';
import type { ReviewAnalysisResult } from './core/review';
import { decodeSetup, encode } from './setup';
import type { ArenaStatus } from './arenaStorage.web';
import { reviewTrendMove } from './trendMove';
import type { ReportGrade } from './trendReport';
import type { AccountInfo } from './account.types';

export type Caps = {
  enabled: boolean;
  authenticated: boolean;
  scope?: string;
  account?: AccountInfo;
  acceptNew: boolean;
  maxThreads: { cpp: number; pikafish: number; js?: number };
  scheduler?: { operator: boolean; domains: string[] };
};
export type CloudBatch = {
  id: string;
  createdAt: string;
  status: Exclude<ArenaStatus, 'idle'> | 'queued';
  revision: number;
  controlVersion: number;
  currentNumber: number;
  config: ArenaConfig;
  standings: { A: number; B: number; draws: number; completed: number };
  rulesVersion: string;
  gradeVersion: string;
  waitReason?: string;
  error: null | { message: string; requestId: string };
};
type GameInfo = {
  number: number;
  red: Seat;
  black: Seat;
  ply: number;
  turn: 'red' | 'black';
  reason?: string;
  lastMove?: ReviewAnalysisResult['move'];
  redScore: number | null;
  grade?: ReportGrade;
};
export type Preview = GameInfo & { pieces: ArenaGame['review']['pieces']; judging: boolean };
export type GameSummary = Omit<GameInfo, 'reason' | 'lastMove' | 'grade'> & {
  id: string;
  lastSeq: number;
  board: string;
  reason: string | null;
  result: string;
  lastMove: GameInfo['lastMove'] | null;
  grade: ReportGrade | null;
};
export type Snapshot = { batch: CloudBatch; games: GameSummary[] };
type Step = { seq: number; role: Role; point: Omit<ReviewAnalysisResult, 'banned'> & { banned?: [number, string][] } };
type Page = { through: number; nextAfter: number | null; items: Step[] };
export type Intent = { path: string; key: string; body: ArenaConfig | { action: string; controlVersion: number } };
export const batches = '/arena/batches';
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal; key?: string; scope?: string; etag?: string } = {},
) {
  const { body, method, signal, key, scope, etag } = options;
  // Older iOS WebViews have AbortController but not AbortSignal.any.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 12000);
  try {
    const response = await fetch('/api/v1' + path, {
      method: method ?? (body ? 'POST' : 'GET'),
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'X-XQ-Client': 'web',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(scope ? { 'X-XQ-Scope': scope } : {}),
        ...(etag ? { 'If-None-Match': etag } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 304 || response.status === 204) return { data: undefined, etag };
    if (!response.headers.get('content-type')?.includes('application/json')) throw new ApiError(503, '云端服务暂不可用');
    const data = await response.json();
    if (!response.ok) throw new ApiError(response.status, data.message || '云端请求失败');
    return { data: data as T, etag: response.headers.get('etag') ?? undefined };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
export function preview(game: ArenaGame): Preview {
  const { number, red, black, review, reason, points, searches } = game,
    ply = searches.length;
  return {
    number,
    red,
    black,
    ply,
    turn: review.turn,
    reason,
    pieces: review.pieces,
    lastMove: searches.at(-1)?.move,
    redScore: points[ply]?.redScore ?? null,
    grade: reviewTrendMove(review.history, points, ply)?.grade,
    judging: nextRole(game) === 'judge',
  };
}
export function remotePreview(game: GameSummary): Preview {
  return {
    ...game,
    reason: game.reason ?? undefined,
    lastMove: game.lastMove ?? undefined,
    grade: game.grade ?? undefined,
    pieces: decodeSetup(game.board),
    judging: game.lastSeq % 2 === 0,
  };
}
export function volumes(games: GameSummary[]) {
  const parts: GameSummary[][] = [];
  let count = 0;
  for (const game of games) {
    if (!parts.length || parts.at(-1)!.length >= 10 || count + game.ply > 5000) {
      parts.push([]);
      count = 0;
    }
    parts.at(-1)!.push(game);
    count += game.ply;
  }
  return parts;
}
export function checkVersion(row: CloudBatch) {
  if (row.rulesVersion !== 'arena-1' || row.gradeVersion !== 'trend-1')
    throw Error('当前网页无法读取该批次的棋规或评级版本，请更新网页');
}
// An in-progress reader is private to this selection/export. Never mix snapshots across batches.
export async function readGame(
  scope: string,
  batch: CloudBatch,
  info: GameSummary,
  signal: AbortSignal,
  prior?: ArenaGame,
  onPage?: (game: ArenaGame) => void,
) {
  checkVersion(batch);
  const { config } = batch,
    through = info.lastSeq;
  let game = prior?.review.id === info.id ? prior : newGame(config, info.number);
  if (game !== prior) game.review.id = info.id;
  let after = game.points.length + game.searches.length;
  const gap = () => new Error(`第 ${info.number} 局数据不完整，请重新读取`);
  if (after > through || game.red !== info.red || game.black !== info.black) throw gap();
  while (after < through) {
    const { data } = await request<Page>(
      `${batches}/${batch.id}/games/${info.number}/steps?after=${after}&through=${through}`,
      { signal, scope },
    );
    if (!data || data.through !== through) throw gap();
    const start = after;
    for (const { seq, role, point } of data.items) {
      if (seq <= after) continue;
      if (seq !== after + 1 || seq > through || role !== nextRole(game)) throw gap();
      game = applyPoint(game, config, { ...point, banned: point.banned ? new Map(point.banned) : undefined });
      after = seq;
    }
    if (start === after || data.nextAfter !== (after === through ? null : after)) throw gap();
    if (after < through) onPage?.(game);
  }
  const board = encode(game.review.pieces)
    .map((r) => r.map((n) => n.toString(16)).join(''))
    .join('/');
  if (
    game.searches.length !== info.ply ||
    board !== info.board ||
    game.review.turn !== info.turn ||
    (game.reason ?? null) !== info.reason ||
    (game.review.recordResult ?? '*') !== info.result
  )
    throw gap();
  return game;
}
