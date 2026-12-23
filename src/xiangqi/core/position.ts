import { canMove, isCheck } from '../engine/ChessPieceRule';
import { drawReason, reversibleHistory } from '../engine/draw';
import { moveKey, repetitionBans } from '../engine/repetition';
import { chooseSelfplayOpening, knownSelfplayOpening } from '../engine/selfplay-opening';
import type { Input, SearchTiming, SearchEvaluation } from '../analysisJobs';
import { type PonderMove } from '../ponder';
import { defaultMoveTimeMs } from '../moveTime';
import type { AnalysisEngine } from '../analysisEngine';
import { engineSettings, swapEngines, type EngineSettings } from '../gameEngine';
import { INITIAL_PIECES } from '../initialPosition';
import type { ColorMode } from '../appearance';
import type { GridPoint, Piece, PieceColor } from '../types';

import { decodeSetup, encode, validateSetup } from '../setup';
import { advanceBoard, legalTargetsFor as targets, samePoint as same } from '../studyInput';
import type { MoveSound } from '../useGameAudio';
import { parseRecordText, type Annotations, type GameRecord, type GameResult } from '../recordFormat';

export interface Settings extends EngineSettings {
  /** Study/analysis engine, independent of the playing AI engines. */
  analysisEngine: AnalysisEngine;
  level?: number;
  defaultLevel?: number;
  showTargets?: boolean;
  flipped?: boolean;
  cloudOpening?: boolean;
  cloudEndgame?: boolean;
  localEndgame?: boolean;
  moveTimeMs: number;
  customMoveTime?: boolean;
  cppThreads: 'auto' | 1 | 2 | 4;
  red: 'human' | 'ai';
  black: 'human' | 'ai';
  hints: boolean;
  candidatePanel: boolean;
  showScore: boolean;
  commentary?: boolean;
  predictionArrow: boolean;
  ponder?: boolean;
  music: boolean;
  soundEffects: boolean;
  colorMode?: ColorMode;
}

interface Position {
  pieces: Piece[];
  turn: PieceColor;
}

export interface Sample {
  ply: number; board: string; turn: PieceColor; name: string; depth?: number;
  totalMs: number; moveBudgetMs: number; timing?: SearchTiming; source: 'book' | 'search' | 'static' | 'backup' | 'forced' | 'graph';
}
type TimedSample = Sample & { depth: number };

function isTimedSample(sample: Sample): sample is TimedSample {
  return sample.source !== 'book' && sample.source !== 'forced' && sample.depth !== undefined;
}
interface AIReport { sample: Sample; name: string; turn: PieceColor; evaluation?: SearchEvaluation }

export interface Game extends Position {
  annotations: Annotations;
  recordResult?: GameResult;
  pgnHeaders?: Record<string, string>;
  resigned?: PieceColor;
  started?: number;
  updated?: number;
  created?: boolean;
  archived?: boolean;
  id: string;
  selfplayOpening: string | null;
  sound?: { kind: MoveSound };
  samples: TimedSample[];
  settings: Settings;
  history: (Position & { computer: boolean; aiReport?: AIReport; hash: bigint; move: { from: GridPoint; to: GridPoint }; before: number[][]; after: number[][] })[];
  selected: GridPoint | null;
}

export type SavedSession = Pick<Game, 'id' | 'settings' | 'started' | 'updated' | 'created' | 'archived' | 'resigned'> & {
  body: string;
  computerMoves?: boolean[];
};

export function newGameId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function initialGame(settings: Settings, turn: PieceColor, selfplayOpening: string | null = chooseSelfplayOpening()): Game {
  return { started: Date.now(), id: newGameId(), annotations: {}, selfplayOpening, pieces: INITIAL_PIECES, turn, selected: null, settings, history: [], samples: [] };
}

export function rematchWithSwappedEngines(game: Game): Game {
  const origin = game.history[0] ?? game;
  const settings = {...game.settings, ...swapEngines(game.settings)};
  return {...initialGame(settings, origin.turn, game.selfplayOpening), pieces:origin.pieces, created:true};
}

export function advancePosition(position: Position, from: GridPoint, to: GridPoint, computer: boolean, aiReport?: AIReport) {
  const {pieces,snapshot} = advanceBoard(position,from,to);
  return {pieces, snapshot:{...snapshot,computer,aiReport}};
}

export function move(game: Game, from: GridPoint, to: GridPoint, aiReport?: AIReport): Game {
  const {pieces, snapshot} = advancePosition(game, from, to, game.settings[game.turn] === 'ai', aiReport);
  const samples = aiReport && isTimedSample(aiReport.sample)
    ? [...game.samples.slice(-29), aiReport.sample] : game.samples;
  const capture = Boolean(snapshot.before[to.row][to.col]);
  const check = game.settings.soundEffects && isCheck(snapshot.after.slice().reverse(), game.turn === 'black');
  return { ...game, recordResult:undefined, updated:Date.now(), samples, history: [...game.history, snapshot], pieces, selected: null,
    sound: { kind: check ? 'check' : (capture ? 'capture' : 'move') },
    turn: game.turn === 'red' ? 'black' : 'red' };
}

// Rebuild the same child and rule history that committing this move would create.
export function ponderChildInput(parent: Position & Pick<Game,'history'>, {from,to}: PonderMove,
  rules:number[][], bans:Map<number,string>): Input | null {
  if (!parent.pieces.some(p => p.color === parent.turn && same(p.at,from)) ||
      !targets(rules,from,bans).some(at => same(at,to))) return null;
  const {pieces,snapshot} = advancePosition(parent,from,to,false);
  const history = [...parent.history,snapshot];
  const board = snapshot.after;
  const turn = parent.turn === 'red' ? 'black' : 'red';
  const childBans = repetitionBans(history,pieces,board,turn);
  if (!findMove(pieces,board.slice().reverse(),turn,childBans) || drawReason(board,turn,history)) return null;
  return {board,red:turn==='red',ply:history.length,banned:[...childBans.keys()],
    history:history.map(step=>step.hash),reversible:reversibleHistory(board,turn,history)};
}

export function findMove(pieces: Piece[], rules: number[][], turn: PieceColor, bans: Map<number, string>) {
  if (!pieces.some(p => p.color === turn && p.kind === 'king')) return null;
  let first: { from: GridPoint; to: GridPoint; only: boolean } | null = null;
  for (const p of pieces) {
    if (p.color !== turn) continue;
    for (const to of targets(rules, p.at, bans)) {
      if (first) return { ...first, only: false };
      first = { from: p.at, to, only: true };
    }
  }
  return first;
}

export type CheckLabel = '将军' | '绝杀' | '困毙' | '和棋';

export function boardNotice(pieces:Piece[], rules:number[][], turn:PieceColor, bans:Map<number,string>, legal:boolean, check:boolean): CheckLabel | null {
  if (legal) return check ? '将军' : null;
  if (!pieces.some(p => p.color === turn && p.kind === 'king')) return null;
  if (bans.size && findMove(pieces, rules, turn, new Map())) return null;
  return check ? '绝杀' : '困毙';
}

export function reviewCheckNotice(review:Game, cursor:number) {
  const step=review.history[cursor];
  const {pieces,turn}=step??review;
  const board=step?.before??review.history[cursor-1]?.after??encode(pieces);
  const rules=board.slice().reverse();
  const history=step ? review.history.slice(0,cursor) : review.history;
  const bans=repetitionBans(history,pieces,board,turn);
  const legal=!!findMove(pieces,rules,turn,bans);
  // Imported games can continue past a local draw threshold or end by agreement.
  if (legal && cursor === review.history.length) {
    const result = review.recordResult;
    if (result === '1/2-1/2' || ((!result || result === '*') && drawReason(board,turn,history))) return '和棋';
  }
  return boardNotice(pieces,rules,turn,bans,legal,isCheck(rules,turn==='red'));
}

export function undoIndex({ history, settings, resigned }: Game, finished: boolean) {
  const last = history.length - 1;
  if (resigned || last < 0) return -1;
  if (settings.red === settings.black) return last;
  if (!history[last].computer) return finished ? last : -1;
  return last > 0 && !history[last - 1].computer ? last - 1 : -1;
}

export function serializeRecord(line: Game, cursor: number | null, result = line.recordResult) {
    const origin = line.history[0] ?? line;
    const setup = origin.pieces === INITIAL_PIECES ? undefined :
      encode(origin.pieces).map(row=>row.map(n=>n.toString(16)).join('')).join('/');
    return JSON.stringify({ setup, selfplayOpening: line.selfplayOpening, initialTurn: origin.turn, format: 'xiangqi-record', version: 1, cursor: cursor ?? line.history.length,
      result, pgnHeaders:line.pgnHeaders, annotations:line.annotations, turn: line.turn, moves: line.history.map(({ turn, move: { from, to } }) =>
        [turn, from.col, from.row, to.col, to.row]) });
  }

export function readGameRecord(text: string, settings: Settings) {
  return restoreGameRecord(parseRecordText(text), settings);
}

export function restoreGameSession(session: SavedSession, preferences: Settings): Game {
  const {body, settings, computerMoves, id, started, updated, created, archived, resigned} = session;
  const merged = {...preferences, ...settings};
  Object.assign(merged, engineSettings(merged));
  // Older sessions saved the duration alone. Infer their mode from that duration.
  if (settings?.moveTimeMs !== undefined) merged.customMoveTime = settings.customMoveTime;
  const {restored} = readGameRecord(body, merged);
  // Legacy sessions reconstruct move ownership from their last saved player settings.
  if (Array.isArray(computerMoves) && computerMoves.length === restored.history.length &&
      computerMoves.every(flag => typeof flag === 'boolean')) {
    restored.history.forEach((step, ply) => { step.computer = computerMoves[ply]; });
  }
  return {...restored, id, started, updated, created, archived, resigned, sound: undefined};
}

function withRecordMetadata(game: Game, line: GameRecord) {
  return { ...game, turn: line.turn, annotations: line.annotations ?? {}, pgnHeaders: line.pgnHeaders, recordResult: line.result };
}

/** Append a validated study move to the already-restored prefix displayed on the board. */
export function advanceStudyReview(review: Game, cursor: number, line: GameRecord) {
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > review.history.length || line.moves.length !== cursor + 1) {
    throw Error('推演线路与当前手数不符');
  }
  const { pieces, turn } = review.history[cursor] ?? review;
  const [side, x, y, tx, ty] = line.moves[cursor];
  if (turn !== side) throw Error('推演行棋方与局面不符');
  const prefix = cursor === review.history.length ? review :
    { ...review, pieces, turn, history: review.history.slice(0, cursor) };
  return withRecordMetadata(move(prefix, {col:x,row:y}, {col:tx,row:ty}), line);
}

export function restoreGameRecord(data: GameRecord, settings: Settings = defaultSettings, mode: 'play' | 'replay' | 'endgame' = 'play') {
  const first = data.initialTurn ?? data.moves[0]?.[0] ?? data.turn;
  if (first !== 'red' && first !== 'black') throw Error('先行方无效');
  const opening = data.setup === undefined && data.selfplayOpening && knownSelfplayOpening(data.selfplayOpening) ? data.selfplayOpening :
    data.setup === undefined && data.selfplayOpening === undefined && !data.moves.length ? chooseSelfplayOpening() : null;
  let restored = initialGame(settings, first, opening);
  if (data.setup !== undefined) {
    restored.pieces = decodeSetup(data.setup);
    validateSetup(restored.pieces, first);
  }
  for (const [i, entry] of data.moves.entries()) {
    const error = () => new Error(`第 ${i + 1} 手无效`);
    if (!Array.isArray(entry) || entry.length !== 5) throw error();
    const [side, x, y, tx, ty] = entry;
    if ((side !== 'red' && side !== 'black') || ![x,y,tx,ty].every(Number.isInteger) ||
      x < 0 || x > 8 || tx < 0 || tx > 8 || y < 0 || y > 9 || ty < 0 || ty > 9) throw error();
    const board = encode(restored.pieces);
    // Historical scores can contain repetitions allowed by the original event.
    // Apply this app's long-check/chase ruling when importing into a live game.
    if (mode === 'endgame') {
      if (side !== restored.turn) throw error();
      if (drawReason(board,side,restored.history)) throw Error(`第 ${i} 手后已和棋，请回到更早的局面`);
    }
    const banned = mode !== 'replay' && repetitionBans(restored.history, restored.pieces, board, side).has(moveKey(x,y,tx,ty));
    if (!restored.pieces.some(p => p.color === side && p.kind === 'king') ||
      !board[y][x] || (board[y][x] < 8) !== (side === 'red') ||
      banned || !canMove(board.slice().reverse(),9-y,x,9-ty,tx)) throw error();
    restored = move({ ...restored, turn: side }, { col:x, row:y }, { col:tx, row:ty });
  }
  return { restored: withRecordMetadata(restored, data), cursor: data.cursor };
}

/** Start a real match with the displayed prefix, including its rule history.
 * No later move, result, branch or commentary belongs in the live game. */
export function endgameMatch(record: GameRecord, player: PieceColor, settings: Settings) {
  const {cursor,setup} = record;
  if (!setup || !Number.isInteger(cursor) || cursor < 0 || cursor > record.moves.length) throw Error('残局起点或手数无效');
  const initialTurn = record.initialTurn ?? record.moves[0]?.[0] ?? record.turn;
  const turn = cursor % 2 ? (initialTurn==='red'?'black':'red') : initialTurn;
  const match: Settings = {...settings, red:player==='red'?'human':'ai', black:player==='black'?'human':'ai',
    flipped:player==='black'};
  const {restored} = restoreGameRecord({format:'xiangqi-record',version:1,setup,initialTurn,turn,cursor,
    moves:record.moves.slice(0,cursor)}, match, 'endgame');
  if (finalPositionResult(restored) !== '*') throw Error('当前局面已结束，请退回前一步再实战');
  return {...restored, created:true, sound:undefined};
}

export function finalPositionResult(line: Game): GameResult {
  if (line.resigned) return line.resigned === 'red' ? '0-1' : '1-0';
  const board = encode(line.pieces);
  const bans = repetitionBans(line.history, line.pieces, board, line.turn);
  if (!findMove(line.pieces, board.slice().reverse(), line.turn, bans)) return line.turn === 'red' ? '0-1' : '1-0';
  return drawReason(board, line.turn, line.history) ? '1/2-1/2' : '*';
}

export function annotationsThrough(annotations: Annotations, ply: number): Annotations {
  return Object.fromEntries(Object.entries(annotations).filter(([key]) => Number(key) <= ply));
}

export function undoGameMove(game: Game, finished: boolean): Game {
  const index = undoIndex(game, finished);
  if (index < 0) return game;
  const { pieces, turn } = game.history[index];
  // A completed game may already be saving. Keep its archive and resume on a separate line.
  return { ...game, ...(finished ? { id: newGameId(), archived: false, created: true } : {}),
    pieces, turn, selected: null, recordResult: undefined, updated: Date.now(),
    annotations: annotationsThrough(game.annotations, index), history: game.history.slice(0, index) };
}

export function gameAtPly(line: Game, ply: number | null) {
  const step = ply === null ? undefined : line.history[ply];
  return step && ply !== null ? { ...line, resigned:undefined, pieces:step.pieces, turn:step.turn,
    history:line.history.slice(0,ply), selected:null } : line;
}

export const defaultSettings: Settings = {
  ...engineSettings(), analysisEngine: 'auto' as const, red: 'human', black: 'ai', moveTimeMs: defaultMoveTimeMs, cppThreads: 'auto',
  hints: false, candidatePanel: false, showScore: false, commentary: false, predictionArrow: false,
  music: false, soundEffects: true, cloudOpening: false, cloudEndgame: false,
};

