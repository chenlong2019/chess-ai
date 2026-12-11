import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useMemo, useRef, useState } from 'react';
import { basicCanMove, canMove, isCheck } from './engine/ChessPieceRule';
import { moveToString, positionHash } from './engine/chess-ai';
import { cloudMoveAllowed, drawReason, reversibleHistory } from './engine/draw';
import { moveKey, repetitionBans } from './engine/repetition';
import { chooseSelfplayOpening, knownSelfplayOpening, openingMoveCode, selfplayOpeningMove } from './engine/selfplay-opening';
import type { Input, Jobs, SearchTiming, SearchEvaluation } from './analysisJobs';
import { iosCloudBook, requestAnalysis, requestCpp, requestPonder, searchHintToDepth, usesCpp } from './analysisClient';
import { choosePonderReply, runPonder, type PonderMove } from './ponder';
import { cloudBookPhase } from './cloudBook';
import { effectiveMoveTimeMs, defaultMoveTimeMs } from './moveTime';
import { deepenHint } from './hintSearch';
import { INITIAL_PIECES } from './initialPosition';
import type { GridPoint, Piece, PieceColor } from './types';

import { decodeSetup, encode, validateSetup } from './setup';
import { legalTargetsFor as targets, resolveBoardPress, samePoint as same } from './studyInput';
import { useGameAudio, type MoveSound } from './useGameAudio';
import { maxRecordChars, parseRecordText, updatedAnnotations, type Annotations, type GameRecord, type GameResult } from './recordFormat';

export interface Settings {
  level?: number;
  defaultLevel?: number;
  showTargets?: boolean;
  flipped?: boolean;
  cloudOpening?: boolean;
  cloudEndgame?: boolean;
  moveTimeMs: number;
  customMoveTime?: boolean;
  cppThreads: 'auto' | 1 | 2 | 4;
  red: 'human' | 'ai';
  black: 'human' | 'ai';
  hints: boolean;
  candidatePanel: boolean;
  predictionArrow: boolean;
  ponder?: boolean;
  music: boolean;
  soundEffects: boolean;
}

interface Position {
  pieces: Piece[];
  turn: PieceColor;
}

interface RankedMove {
  name: string; score: number; depth: number; from: GridPoint; to: GridPoint;
  solved?: boolean;
}

interface Sample {
  ply: number; board: string; turn: PieceColor; name: string; depth?: number;
  totalMs: number; moveBudgetMs: number; timing?: SearchTiming; source: 'book' | 'search' | 'static' | 'backup' | 'forced' | 'graph';
}
type TimedSample = Sample & { depth: number };

function isTimedSample(sample: Sample): sample is TimedSample {
  return sample.source !== 'book' && sample.source !== 'forced' && sample.depth !== undefined;
}
interface AIReport { sample: Sample; name: string; turn: PieceColor; evaluation?: SearchEvaluation }

interface Game extends Position {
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

type SavedSession = Pick<Game, 'id' | 'settings' | 'started' | 'updated' | 'created' | 'archived' | 'resigned'> & {
  body: string;
  computerMoves?: boolean[];
};

function newGameId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function initialGame(settings: Settings, turn: PieceColor, selfplayOpening: string | null = chooseSelfplayOpening()): Game {
  return { started: Date.now(), id: newGameId(), annotations: {}, selfplayOpening, pieces: INITIAL_PIECES, turn, selected: null, settings, history: [], samples: [] };
}

export function advancePosition(position: Position, from: GridPoint, to: GridPoint, computer: boolean, aiReport?: AIReport) {
  const pieces = position.pieces.filter(p => !same(p.at, to))
    .map(p => same(p.at, from) ? { ...p, at: to } : p);
  const board = encode(pieces);
  const before = encode(position.pieces);
  const snapshot = { pieces: position.pieces, turn: position.turn, move: { from, to }, aiReport, before,
    hash: positionHash(before, position.turn === 'red'), after: board, computer };
  return {pieces, snapshot};
}

function move(game: Game, from: GridPoint, to: GridPoint, aiReport?: AIReport): Game {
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

type CheckLabel = '将军' | '绝杀' | '困毙';

function boardNotice(pieces:Piece[], rules:number[][], turn:PieceColor, bans:Map<number,string>, legal:boolean, check:boolean): CheckLabel | null {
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
  if(legal && drawReason(board,turn,history)) return null;
  return boardNotice(pieces,rules,turn,bans,legal,isCheck(rules,turn==='red'));
}

function undoIndex({ history, settings, resigned }: Game, finished: boolean) {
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

export function restoreGameRecord(data: GameRecord, settings: Settings, mode: 'play' | 'replay' = 'play') {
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
    const banned = mode === 'play' && repetitionBans(restored.history, restored.pieces, board, side).has(moveKey(x,y,tx,ty));
    if (!restored.pieces.some(p => p.color === side && p.kind === 'king') ||
      !board[y][x] || (board[y][x] < 8) !== (side === 'red') ||
      banned || !canMove(board.slice().reverse(),9-y,x,9-ty,tx)) throw error();
    restored = move({ ...restored, turn: side }, { col:x, row:y }, { col:tx, row:ty });
  }
  return { restored: withRecordMetadata(restored, data), cursor: data.cursor };
}

function finalPositionResult(line: Game): GameResult {
  if (line.resigned) return line.resigned === 'red' ? '0-1' : '1-0';
  const board = encode(line.pieces);
  const bans = repetitionBans(line.history, line.pieces, board, line.turn);
  if (!findMove(line.pieces, board.slice().reverse(), line.turn, bans)) return line.turn === 'red' ? '0-1' : '1-0';
  return drawReason(board, line.turn, line.history) ? '1/2-1/2' : '*';
}

function annotationsThrough(annotations: Annotations, ply: number): Annotations {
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

function gameAtPly(line: Game, ply: number | null) {
  const step = ply === null ? undefined : line.history[ply];
  return step && ply !== null ? { ...line, resigned:undefined, pieces:step.pieces, turn:step.turn,
    history:line.history.slice(0,ply), selected:null } : line;
}

export function useGame(externallyPaused: boolean) {
  const [line, setGame] = useState(() => initialGame({ red: 'human', black: 'ai', hints: false, candidatePanel: false, predictionArrow: false, music: false, soundEffects: true, cloudOpening: false, cloudEndgame: false, moveTimeMs: defaultMoveTimeMs, cppThreads: 'auto' }, 'red'));
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  useEffect(() => {
    let active = true;
    async function restore() {
      const keys = ['xiangqi.session.v1','xiangqi.preferences','xiangqi.music','xiangqi.soundEffects','xiangqi.candidate-panel','xiangqi.prediction-arrow'];
      const [raw,prefs,music,sounds,panel,arrow] = await Promise.all(keys.map(key=>AsyncStorage.getItem(key)));
      const session = raw ? JSON.parse(raw) : null;
      const preferences = prefs ? JSON.parse(prefs) : {};
      const base = { red:'human', black:'ai', hints:false, candidatePanel:panel==='on', predictionArrow:arrow==='on',
        music:music==='on', soundEffects:sounds!=='off', cloudOpening:false, cloudEndgame:false,
        moveTimeMs:defaultMoveTimeMs, cppThreads:'auto', ...preferences };
      const restored = session ? restoreGameSession(session,base) : initialGame(base,'red');
      if (active) setGame(restored);
    }
    restore().catch(()=>{if(active)setStorageError('读取上次对局失败');}).finally(()=>{if(active)setReady(true);});
    return ()=>{active=false;};
  },[]);
  const body = useMemo(()=>serializeRecord(line,null),[line.history,line.pieces,line.turn,line.selfplayOpening,line.annotations,line.recordResult,line.pgnHeaders]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{
    if(!ready) return;
    const value = JSON.stringify({body,id:line.id,started:line.started,updated:line.updated,created:line.created,archived:line.archived,resigned:line.resigned,settings:line.settings,
      computerMoves:line.history.map(step => step.computer)} satisfies SavedSession);
    AsyncStorage.setItem('xiangqi.session.v1',value).catch(()=>setStorageError('自动保存失败'));
  },[ready,body,line.id,line.started,line.updated,line.created,line.archived,line.resigned,line.settings,line.history]);
  useEffect(()=>{
    if(ready) void AsyncStorage.setItem('xiangqi.preferences',JSON.stringify(line.settings)).catch(()=>setStorageError('设置保存失败'));
  },[ready,line.settings]);
  const [cursor, setCursor] = useState<number | null>(null);
  const game = useMemo(() => gameAtPly(line,cursor), [line,cursor]);
  const [background, setBackground] = useState(false);
  useEffect(() => {
    const sync = (state: string | null) => setBackground(state === 'background' || state === 'inactive');
    const subscription = AppState.addEventListener('change', sync);
    sync(AppState.currentState ?? null);
    return () => subscription?.remove();
  }, []);
  const paused = !ready || externallyPaused || cursor !== null || (Platform.OS === 'ios' && background);
  const { pieces, selected, turn } = game;
  const board = useMemo(() => encode(pieces), [pieces]);
  const rules = useMemo(() => board.slice().reverse(), [board]);
  const bans = useMemo(() => repetitionBans(game.history, pieces, board, turn), [game.history, pieces, board, turn]);
  const banned = useMemo(() => Array.from(bans.keys()) as number[], [bans]);
  const legalTargets = useMemo(() => selected ? targets(rules, selected, bans) : [], [rules, selected, bans]);
  const inCheck = useMemo(() => isCheck(rules, turn === 'red'), [rules, turn]);
  const legalMove = useMemo(() => findMove(pieces, rules, turn, bans), [pieces, rules, turn, bans]);

  const draw = useMemo(() => legalMove && drawReason(board, turn, game.history), [legalMove, board, turn, game.history]);
  const firstMove = game.resigned || draw ? null : legalMove;
  const computer = game.settings[turn] === 'ai';
  const selfplay = game.settings.red === 'ai' && game.settings.black === 'ai';
  const moveBudget = effectiveMoveTimeMs(game.settings);
  const searchPosition = useMemo(() => ({
    id: game.id, board, turn, history: game.history, computer, selfplay, opening: game.selfplayOpening,
    budget: moveBudget, threads: game.settings.cppThreads,
    ponder: game.settings.ponder === true,
    cloudOpening: game.settings.cloudOpening === true, cloudEndgame: game.settings.cloudEndgame === true,
  }), [game.id, board, turn, game.history, computer, selfplay, game.selfplayOpening, moveBudget, game.settings.cppThreads,
    game.settings.cloudOpening, game.settings.cloudEndgame, game.settings.ponder]);
  const [hintRequest,setHintRequest] = useState<{position:typeof searchPosition; retry:number} | null>(null);
  const manualHint = hintRequest?.position === searchPosition;
  const showHints = (game.settings.hints || manualHint) && !computer && !!firstMove;
  const deepHints = showHints && game.settings.red !== game.settings.black;
  const quickCandidates = game.settings.candidatePanel || (showHints && !deepHints);
  const [analysis, setAnalysis] = useState<{
    position: typeof searchPosition; moves: RankedMove[];
  } | null>(null);
  useEffect(() => {
    if (paused || !firstMove || !quickCandidates) return;
    let active = true;
    const timer = setTimeout(async () => {
      // Native candidate ranking shares the UI thread with delivery of the AI move.
      const timeMs = computer && !selfplay ? Math.min(80, Math.floor(moveBudget / 5)) : 800;
      const moves = await requestAnalysis('hints', { board, banned, red: turn === 'red', timeMs });
      if (active) setAnalysis({ position:searchPosition, moves });
    }, computer && !selfplay ? 0 : 245);
    return () => { active = false; clearTimeout(timer); };
  }, [board, banned, paused, firstMove, turn, quickCandidates, searchPosition, computer, selfplay, moveBudget]);

  const [hint, setHint] = useState<{
    position:typeof searchPosition; move?:RankedMove; target?:number; proven?:boolean; error?:string;
  } | null>(null);
  const hintRetry = manualHint ? hintRequest.retry : 0;
  useEffect(() => {
    if (!deepHints || paused || background) return;
    const controller = new AbortController();
    const {board, turn, history, threads} = searchPosition;
    const input: Input = {board, red:turn==='red', banned, cppThreads:threads, book:false, ply:history.length,
      history:history.map(step => step.hash), reversible:reversibleHistory(board, turn, history)};
    void deepenHint(input, controller.signal, (result, target) => {
      const {fx, fy, tx, ty, depth, score, proven} = result;
      const from = {col:fx,row:fy}, to = {col:tx,row:ty};
      if (!pieces.some(p => p.color === turn && same(p.at, from)) || !targets(rules, from, bans).some(p => same(p, to)))
        throw Error('提示着法未通过棋规校验');
      const name = moveToString({fx,fy,tx,ty,piece:board[fy][fx]});
      setHint({position:searchPosition, target, proven, move:{from,to,name,depth,score}});
    }, searchHintToDepth).catch(() => {
      if (!controller.signal.aborted) setHint(current => ({
        ...(current?.position === searchPosition ? current : {}), position:searchPosition, error:'搜索中断，点「提示」重试',
      }));
    });
    return () => controller.abort();
  }, [deepHints, paused, background, searchPosition, banned, bans, pieces, rules, hintRetry]);

  const [progress, setProgress] = useState<{ position: typeof searchPosition; evaluation: SearchEvaluation } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{position: typeof searchPosition; message:string} | null>(null);
  const [forecast, setForecast] = useState<{
    position: typeof searchPosition; name: string; from: GridPoint; to: GridPoint;
  } | null>(null);
  const [pondered,setPondered] = useState<{
    position: typeof searchPosition; lines: {move:RankedMove; reply:Jobs['move']}[];
  } | null>(null);
  const prepared = useRef<{history:Game['history']; settings:Settings; reply:Jobs['move']} | null>(null);
  const panelMoves = game.settings.candidatePanel && analysis?.position === searchPosition ? analysis.moves : undefined;
  const precedingStep = game.history.at(-1);
  useEffect(() => {
    if (paused || background || !searchPosition.ponder) prepared.current = null;
    if (!usesCpp || !searchPosition.ponder || paused || background || computer || selfplay || !firstMove ||
        !precedingStep?.computer || deepHints || (game.settings.candidatePanel && !panelMoves)) return;
    const controller = new AbortController();
    const lines:{move:RankedMove; reply:Jobs['move']}[] = [];
    const timer = setTimeout(() => {
      const {history,budget} = searchPosition;
      const input:Input = {board,red:turn==='red',banned,timeMs:budget,ply:history.length,
        history:history.map(step=>step.hash),reversible:reversibleHistory(board,turn,history)};
      void runPonder(input,panelMoves ?? [],
        candidate => ponderChildInput({pieces,turn,history},candidate,rules,bans),
        controller.signal,requestPonder,(candidate,reply)=>{
          if (controller.signal.aborted || !reply.best) return;
          const {from,to}=candidate;
          const name=moveToString({fx:from.col,fy:from.row,tx:to.col,ty:to.row,piece:board[from.row][from.col]});
          // Child scores are for the AI. The panel evaluates the player's move.
          const solved=!!reply.timing.graph;
          const move={from,to,name,score:-reply.best.score,depth:solved ? 0 : reply.best.depth+1,solved};
          lines.push({move,reply});
          setPondered({position:searchPosition,lines:[...lines]});
        }).catch(()=>{}); // A speculative failure must not interrupt a player's turn.
    },250);
    return ()=>{clearTimeout(timer); controller.abort();};
  },[background,paused,computer,selfplay,firstMove,deepHints,precedingStep,panelMoves,game.settings.candidatePanel,
    searchPosition,board,turn,banned,pieces,rules,bans]);

  useEffect(() => {
    if (paused || !firstMove || (!computer && (!game.settings.predictionArrow || deepHints))) return;
    let active = true;
    const started = performance.now();
    const budget = computer ? searchPosition.budget : 5000;
    const humanMatch = computer && !selfplay;
    const deepSearch = budget >= 30000;
    const selfplayDeadline = selfplay ? Date.now() + 250 + budget : undefined;
    const controller = new AbortController();
    function publish(reply: { from: GridPoint; to: GridPoint }, evaluation?: SearchEvaluation, timing?: SearchTiming, source: Sample['source'] = 'backup') {
      if (!active) return;
      active = false;
      const { from, to } = reply;
      const name = moveToString({ fx: from.col, fy: from.row, tx: to.col, ty: to.row, piece: board[from.row][from.col] });
      if (!computer) {
        setForecast({ position: searchPosition, name, from, to });
        return;
      }
      const encoded = board.map(row => row.map(piece => piece.toString(16)).join('')).join('/');
      setGame(current => {
        if (current.resigned || current.id !== searchPosition.id || current.history !== searchPosition.history ||
            current.pieces !== pieces || current.turn !== turn || current.settings[turn] !== 'ai') return current;
        const sample: Sample = { ply: current.history.length + 1, turn, name, board: encoded,
          totalMs: Math.round(performance.now() - started), moveBudgetMs: budget, source, timing,
          depth: timing?.book ? undefined : evaluation?.depth ?? 0 };
        return move(current, from, to, { name, turn, evaluation, sample });
      });
    }
    if (computer && firstMove.only) {
      publish(firstMove, undefined, undefined, 'forced');
      return;
    }
    const cpp = computer && usesCpp;
    const cached = prepared.current;
    const reply = cpp && searchPosition.ponder && cached?.history === game.history &&
      effectiveMoveTimeMs(cached.settings) === budget && cached.settings.cppThreads === searchPosition.threads &&
      !!cached.settings.cloudOpening === searchPosition.cloudOpening && !!cached.settings.cloudEndgame === searchPosition.cloudEndgame
      ? cached.reply : undefined;
    const pre = reply?.best;
    const legalPrepared = pre && pieces.some(p=>p.color===turn && p.at.col===pre.fx && p.at.row===pre.fy) &&
      targets(rules,{col:pre.fx,row:pre.fy},bans).some(at=>at.col===pre.tx && at.row===pre.ty);
    function backup() {
      if (legalPrepared && pre && reply) {
        publish({from:{col:pre.fx,row:pre.fy},to:{col:pre.tx,row:pre.ty}}, {score:pre.score,depth:pre.depth},
          {...reply.timing, ponderMs:reply.timing.searchMs}, reply.timing.graph ? 'graph' : 'search');
      } else if (firstMove) publish(firstMove);
    }
    let watchdog = selfplay ? setTimeout(() => {
      if (cpp) controller.abort();
      else publish(firstMove);
    }, budget + (cpp ? 6000 : 350)) : undefined;
    const timer = setTimeout(async () => {
      if (!active) return;
      setProgress(null);
      setFailure(null);
      try {
        const lookup = computer && (searchPosition.cloudOpening || searchPosition.cloudEndgame) && !banned.length ? iosCloudBook : null;
        const reversible = cpp || lookup || humanMatch ? reversibleHistory(board, turn, game.history) : undefined;
        let searchBudget = budget;
        if (lookup && reversible) {
          const lookupStarted = performance.now();
          const hit = await lookup({
            board: board.map(row => row.map(piece => piece.toString(16)).join('')).join('/'),
            turn, ply: game.history.length, banned, reversible, budget, signal: controller.signal,
            opening: searchPosition.cloudOpening, endgame: searchPosition.cloudEndgame,
            allowed: move => cloudMoveAllowed(board, turn, game.history, banned, move),
          });
          if (!active || controller.signal.aborted) return;
          if (hit) {
            const [fx, fy, tx, ty] = Array.from(hit.move, Number);
            publish({from:{col:fx,row:fy}, to:{col:tx,row:ty}}, undefined,
              {path:'cloud', budget, book:hit.book}, 'book');
            return;
          }
          if (!humanMatch) searchBudget = Math.max(1, budget - Math.ceil(performance.now() - lookupStarted));
        }
        const webCloudBook = Platform.OS === 'web' && computer && (searchPosition.cloudOpening || searchPosition.cloudEndgame)
          ? cloudBookPhase({board, ply:game.history.length, opening:searchPosition.cloudOpening, endgame:searchPosition.cloudEndgame})
          : null;
        const bookMove = selfplay && !webCloudBook && selfplayOpeningMove(searchPosition.opening, game.history, board, turn, bans);
        if (bookMove) {
          publish(bookMove, undefined, undefined, 'book');
          return;
        }
        const input: Input = { board, reversible, banned, red: turn === 'red', ply: game.history.length, history: game.history.map(step => step.hash),
          book: !selfplay, cloudBook: webCloudBook ?? undefined, deepSearch, timeMs: searchBudget,
          cppThreads: game.settings.cppThreads, moveDeadline: selfplayDeadline, gameplaySearch: humanMatch };
        // The engine owns its search clock. Allow a stalled request extra time for delivery.
        if (humanMatch) watchdog = setTimeout(() => { controller.abort(); backup(); }, budget + 6000);
        const result = cpp ? await requestCpp(input, controller.signal) : await requestAnalysis('move', input, computer ? evaluation => {
            if (active) setProgress({ position: searchPosition, evaluation });
          } : undefined, controller.signal);
        if (!active) return;
        const {best,timing} = choosePonderReply(result,legalPrepared ? reply : undefined);
        if (best) {
          const from = { col: best.fx, row: best.fy };
          const to = { col: best.tx, row: best.ty };
          if (pieces.some(p => p.color === turn && same(p.at, from)) && targets(rules, from, bans).some(p => same(p, to))) {
            if (timing.book) publish({ from, to }, undefined, timing, 'book');
            else publish({ from, to }, { score: best.score, depth: best.depth }, timing,
              timing.graph ? 'graph' : best.book ? 'book' : best.depth ? 'search' : 'static');
            return;
          }
        }
        if (timing.path === 'cpp') throw Error('C++ 返回的着法未通过棋规校验');
        if (humanMatch) backup();
        else publish(firstMove, undefined, timing, 'backup');
      } catch (error) {
        if (active && humanMatch) backup();
        else if (active && !cpp && computer) publish(firstMove);
        if (active && cpp) setFailure({position: searchPosition,message:controller.signal.aborted ? 'C++ 搜索超时' :
          error instanceof TypeError ? '无法连接 C++ 引擎服务' : error instanceof Error ? error.message : 'C++ 服务异常'});
      } finally { clearTimeout(watchdog); }
    }, humanMatch ? 0 : 250);
    return () => { active = false; clearTimeout(timer); clearTimeout(watchdog); controller.abort(); };
  }, [board, banned, bans, computer, firstMove, game.history, game.settings.cppThreads, game.settings.predictionArrow, paused, pieces, rules, turn, attempt, selfplay, searchPosition, deepHints]);

  const [invalidMove,setInvalidMove]=useState<{board:number[][]}|null>(null);
  useEffect(()=>{
    if(!invalidMove)return;
    const timer=setTimeout(()=>setInvalidMove(null),1400);
    return ()=>clearTimeout(timer);
  },[invalidMove]);
  function press(at: GridPoint) {
    if (paused || computer || !firstMove) return;
    const action = resolveBoardPress(pieces, turn, selected, legalTargets, at);
    setInvalidMove(action.invalid ? {board} : null);
    if (action.move && selected) {
      const next = move(game,selected,at);
      const hit = pondered?.position === searchPosition && searchPosition.ponder && !deepHints && !background
        ? pondered.lines.find(({move})=>same(move.from,selected) && same(move.to,at)) : undefined;
      prepared.current = hit ? {history:next.history,settings:next.settings,reply:hit.reply} : null;
      setGame(current=>current===game ? next : current);
      return;
    }
    setGame(current => {
      if (current !== game) return current;
      if (action.selected !== selected) return { ...game, selected: action.selected };
      if (selected && inCheck && game.settings.soundEffects) {
        const fromRow = 9 - selected.row;
        const toRow = 9 - at.row;
        if (basicCanMove(rules, fromRow, selected.col, toRow, at.col) &&
            !canMove(rules, fromRow, selected.col, toRow, at.col)) {
          return { ...current, sound: { kind: 'mustRespond' } };
        }
      }
      return game;
    });
  }

  function flipBoard() {
    setGame(current => ({ ...current, settings: { ...current.settings, flipped: !current.settings.flipped } }));
  }
  function apply(settings: Settings, side: PieceColor, fresh: boolean) {
    for (const key of ['music', 'soundEffects'] as const) {
      if (settings[key] !== line.settings[key])
        void AsyncStorage.setItem('xiangqi.' + key, settings[key] ? 'on' : 'off').catch(() => {});
    }
    if(settings.predictionArrow!==line.settings.predictionArrow)
      void AsyncStorage.setItem('xiangqi.prediction-arrow',settings.predictionArrow?'on':'off').catch(()=>{});
    if(settings.candidatePanel!==line.settings.candidatePanel)
      void AsyncStorage.setItem('xiangqi.candidate-panel',settings.candidatePanel?'on':'off').catch(()=>{});
    setCursor(null);
    setGame(current => {
      if (!fresh) return { ...current, selected: null, turn: side, settings };
      const first = current.history[0];
      const previous = first ? openingMoveCode(first.move, first.turn) : current.selfplayOpening?.slice(0, 4);
      return { ...initialGame(settings, side, chooseSelfplayOpening(previous)), created:true, samples: current.samples };
    });
  }

  function exportRecord() {
    const result = line.resigned || !line.recordResult || line.recordResult === '*' ? finalPositionResult(line) : line.recordResult;
    return serializeRecord(line, cursor, result);
  }
  function setAnnotation(ply: number, text: string) {
    if (!Number.isInteger(ply) || ply < 0 || ply > line.history.length) throw Error('注解手数无效');
    const annotations = updatedAnnotations(line.annotations, ply, text);
    if (serializeRecord({ ...line, annotations }, cursor).length > maxRecordChars) throw Error('棋谱注解超出容量');
    setGame(current => {
      if (current.id !== line.id || current.history.length < ply) return current;
      return { ...current, annotations: updatedAnnotations(current.annotations, ply, text), updated: Date.now() };
    });
  }
  function importRecord(text: string) {
    const { restored, cursor } = readGameRecord(text, line.settings);
    setGame({ ...restored, sound: undefined });
    setCursor(cursor);
  }
  function continueHere(ply=cursor) {
    if(ply!==null && (!Number.isInteger(ply) || ply<0 || ply>line.history.length)) return;
    const position=gameAtPly(line,ply);
    const branching = ply !== null && ply < line.history.length;
    setGame({ ...position, ...(branching ? {id:newGameId(),archived:false,resigned:undefined,recordResult:undefined,
      annotations:annotationsThrough(line.annotations,ply)} : {}), selected: null });
    setCursor(null);
  }

  function undo() {
    if (cursor !== null) return;
    setGame(current => current.id === line.id && current.history === line.history
      ? undoGameMove(current, !firstMove) : current);
  }

  const side = turn === 'red' ? '红方' : '黑方';
  const checkNotice = useMemo<CheckLabel|null>(() => draw ? null : boardNotice(pieces,rules,turn,bans,!!legalMove,inCheck),
    [draw, legalMove, inCheck, pieces, turn, bans, rules]);
  useGameAudio(line.settings.music, line.settings.soundEffects, line.sound, cursor === null && checkNotice === '绝杀');
  const status = game.resigned ? (game.resigned==='red'?'黑方胜 · 红方认输':'红方胜 · 黑方认输') : draw ? '和棋 · ' + ({threefold:'三次重复局面','60 non-capture plies':'连续60手未吃子','no attacking material':'双方均无攻击子力'}[draw]) : !firstMove ? (turn === 'red' ? '黑方胜' : '红方胜') + (checkNotice ? ' · ' + side + '被' + checkNotice : '')
    : computer ? side + '思考中…' : inCheck ? side + '被将军，请应将' : side + '走棋';
  const quickMoves = useMemo(() => {
    const moves = analysis?.position === searchPosition ? analysis.moves : [];
    if (deepHints || !searchPosition.ponder || pondered?.position !== searchPosition || !moves.length) return moves;
    const reviewed = pondered.lines.map(line=>line.move).filter(m=>moves.some(move=>same(m.from,move.from) && same(m.to,move.to)));
    const byScore = [...reviewed].sort((a,b)=>b.score-a.score);
    let index = 0;
    // Compare the re-searched candidates among themselves. Other rows retain their quick ranking.
    return moves.map(move=>reviewed.some(m=>same(m.from,move.from) && same(m.to,move.to)) ? byScore[index++] : move);
  },[analysis,deepHints,pondered,searchPosition]);
  const currentHint = deepHints && hint?.position === searchPosition ? hint : null;
  const hintMove = currentHint?.move;
  const candidates = hintMove ? [hintMove, ...quickMoves.filter(m => !same(m.from, hintMove.from) || !same(m.to, hintMove.to))] : quickMoves;
  const recommendation = deepHints ? hintMove : candidates[0];
  const hintText = currentHint?.error ?? (!recommendation ? '正在分析…' : !deepHints ? recommendation.name :
    currentHint?.proven ? recommendation.name + ' · 已确定结果' :
    recommendation.name + (recommendation.depth === currentHint?.target ? ' · 已完成 ' + recommendation.depth + ' 层' :
      ' · 已完成 ' + recommendation.depth + ' / ' + currentHint?.target + ' 层，继续分析中'));
  const previous = cursor === null ? game.history[undoIndex(game, !firstMove)] : undefined;
  const lastMove = game.history[game.history.length - 1]?.move;
  const notation = useMemo(() => line.history.map(({ before, move: { from, to }, turn }) => ({
    turn, name: moveToString({ fx:from.col, fy:from.row, tx:to.col, ty:to.row, piece:before[from.row][from.col] }),
  })), [line.history]);
  const state = useMemo(() => ({ pieces, selected, legalTargets, lastMove, turn }), [pieces, selected, legalTargets, lastMove, turn]);
  function startSetup(pieces: Piece[], side: PieceColor) {
    validateSetup(pieces, side);
    const rules = encode(pieces).reverse();
    if (!findMove(pieces, rules, side, new Map())) {
      throw Error(isCheck(rules, side === 'red') ? '先行方已被绝杀，请调整局面' : '先行方已被困毙，请调整局面');
    }
    setCursor(null);
    setGame({...initialGame(line.settings, side, null), created:true, pieces});
  }
  return { archived:line.archived, markArchived:(id:string)=>setGame(g=>g.id===id?{...g,archived:true}:g), hasSession:Boolean(line.created || line.history.length), ready, storageError, body, started:line.started, updated:line.updated, resign:(side:PieceColor)=>setGame(g=>({...g,resigned:side,updated:Date.now()})), id: line.id, state, checkNotice, startSetup, press, exportRecord, importRecord, continueHere, cursor, setCursor,
    engineError: computer && !paused && failure?.position === searchPosition ? failure.message : null,
    retry: () => { setFailure(null); setAttempt(n => n+1); },
    length: line.history.length, notation, annotations:line.annotations, setAnnotation, lastName: notation[game.history.length - 1]?.name,
    status: invalidMove?.board===board && firstMove ? (inCheck?'请先应将':'不符合走棋规则') :
      bans.size ? status + ' · ' + [...new Set(bans.values())].join('/') + '须变着' : status, apply, undo, flipBoard,
    liveEvaluation: computer && !paused && progress?.position === searchPosition ? progress.evaluation : null,
    lastAI: game.history.slice().reverse().find(step => step.computer)?.aiReport,
    samples: game.samples, candidates, finished: !firstMove,
    prediction: !paused && (manualHint || (deepHints && game.settings.predictionArrow)) ? recommendation ?? null :
      game.settings.predictionArrow && !paused && firstMove && forecast?.position === searchPosition ? forecast : null,
    undoReturnsToAI: !!previous && game.settings[previous.turn] === 'ai',
    requestHint:()=>setHintRequest({position:searchPosition, retry:hintRetry + (currentHint?.error ? 1 : 0)}),
    canUndo: !!previous, settings: game.settings, turn, showHints, hintText };
}
