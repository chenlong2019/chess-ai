import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useMemo, useState } from 'react';
import { canMove, isCheck } from './engine/ChessPieceRule';
import { moveToString, positionHash } from './engine/chess-ai';
import { drawReason } from './engine/draw';
import { moveKey, repetitionBans } from './engine/repetition';
import type { Input, SearchTiming, SearchEvaluation } from './analysisJobs';
import { requestAnalysis, requestCpp, usesCpp } from './analysisClient';
import { INITIAL_PIECES } from './initialPosition';
import type { GridPoint, Piece, PieceColor } from './types';

import { decodeSetup, encode, validateSetup } from './setup';

function same(a: GridPoint, b: GridPoint) {
  return a.col === b.col && a.row === b.row;
}

// The reference rules number ranks from Red's baseline. The AI and canvas use Black's.
function targets(board: number[][], from: GridPoint, bans: Map<number, string>) {
  const points: GridPoint[] = [];
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 9; col++) {
      if (!bans.has(moveKey(from.col, from.row, col, row)) && canMove(board, 9 - from.row, from.col, 9 - row, col)) points.push({ row, col });
    }
  }
  return points;
}

export interface Settings {
  moveTimeMs: 5000 | 60000;
  cppThreads: 'auto' | 1 | 2;
  red: 'human' | 'ai';
  black: 'human' | 'ai';
  hints: boolean;
  candidatePanel: boolean;
  predictionArrow: boolean;
}

interface Position {
  pieces: Piece[];
  turn: PieceColor;
}

interface Sample {
  ply: number; board: string; turn: PieceColor; name: string; depth: number;
  totalMs: number; timing?: SearchTiming; source: 'book' | 'search' | 'static' | 'backup' | 'forced' | 'graph';
}
interface AIReport { sample: Sample; name: string; turn: PieceColor; evaluation?: SearchEvaluation }

interface Game extends Position {
  samples: Sample[];
  settings: Settings;
  history: (Position & { computer: boolean; aiReport?: AIReport; hash: bigint; move: { from: GridPoint; to: GridPoint }; before: number[][]; after: number[][] })[];
  selected: GridPoint | null;
}

function initialGame(settings: Settings, turn: PieceColor): Game {
  return { pieces: INITIAL_PIECES, turn, selected: null, settings, history: [], samples: [] };
}

function move(game: Game, from: GridPoint, to: GridPoint, aiReport?: AIReport): Game {
  const pieces = game.pieces.filter(p => !same(p.at, to))
    .map(p => same(p.at, from) ? { ...p, at: to } : p);
  const board = encode(pieces);
  const before = encode(game.pieces);
  const snapshot = { pieces: game.pieces, turn: game.turn, move: { from, to }, aiReport, before,
    hash: positionHash(before, game.turn === 'red'), after: board, computer: game.settings[game.turn] === 'ai' };
  const samples = aiReport && aiReport.sample.source !== 'book' && aiReport.sample.source !== 'forced'
    ? [...game.samples.slice(-29), aiReport.sample] : game.samples;
  return { ...game, samples, history: [...game.history, snapshot], pieces, selected: null, turn: game.turn === 'red' ? 'black' : 'red' };
}

function findMove(pieces: Piece[], rules: number[][], turn: PieceColor, bans: Map<number, string>) {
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

function undoIndex({ history, settings }: Game) {
  const last = history.length - 1;
  if (last > 0 && settings.red !== settings.black && history[last].computer &&
      !history[last - 1].computer) return last - 1;
  return last;
}

export function useGame(externallyPaused: boolean) {
  const [line, setGame] = useState(() => initialGame({ red: 'human', black: 'ai', hints: false, candidatePanel: false, predictionArrow: false, moveTimeMs: 5000, cppThreads: 'auto' }, 'red'));
  useEffect(() => {
    let mounted=true;
    AsyncStorage.getItem('xiangqi.candidate-panel').then(value=>{
      if(mounted && value==='on') setGame(g=>({...g,settings:{...g.settings,candidatePanel:true}}));
    }).catch(()=>{});
    AsyncStorage.getItem('xiangqi.prediction-arrow').then(value=>{
      if(mounted && value==='on') setGame(g=>({...g,settings:{...g.settings,predictionArrow:true}}));
    }).catch(()=>{});
    return ()=>{mounted=false;};
  },[]);
  const [cursor, setCursor] = useState<number | null>(null);
  const game = useMemo(() => {
    const step = cursor === null ? undefined : line.history[cursor];
    return step && cursor !== null ? { ...line, pieces: step.pieces, turn: step.turn,
      history: line.history.slice(0, cursor), selected: null } : line;
  }, [line, cursor]);
  const [background, setBackground] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const sync = (state: string | null) => setBackground(state === 'background' || state === 'inactive');
    const subscription = AppState.addEventListener('change', sync);
    sync(AppState.currentState ?? null);
    return () => subscription.remove();
  }, []);
  const paused = externallyPaused || cursor !== null || background;
  const { pieces, selected, turn } = game;
  const board = useMemo(() => encode(pieces), [pieces]);
  const rules = useMemo(() => board.slice().reverse(), [board]);
  const bans = useMemo(() => repetitionBans(game.history, pieces, board, turn), [game.history, pieces, board, turn]);
  const banned = useMemo(() => Array.from(bans.keys()) as number[], [bans]);
  const legalTargets = useMemo(() => selected ? targets(rules, selected, bans) : [], [rules, selected, bans]);
  const inCheck = useMemo(() => isCheck(rules, turn === 'red'), [rules, turn]);
  const legalMove = useMemo(() => findMove(pieces, rules, turn, bans), [pieces, rules, turn, bans]);

  const draw = useMemo(() => legalMove && drawReason(board, turn, game.history), [legalMove, board, turn, game.history]);
  const firstMove = draw ? null : legalMove;
  const computer = game.settings[turn] === 'ai';
  const showHints = game.settings.hints && !computer && !!firstMove;
  const [analysis, setAnalysis] = useState<{
    board: number[][]; turn: PieceColor; moves: { name: string; score: number; depth: number }[];
  } | null>(null);
  useEffect(() => {
    if (paused || !firstMove || !(game.settings.candidatePanel || showHints)) return;
    let active = true;
    const timer = setTimeout(async () => {
      const moves = await requestAnalysis('hints', { board, banned, red: turn === 'red' });
      if (active) setAnalysis({ board, turn, moves });
    }, 245);
    return () => { active = false; clearTimeout(timer); };
  }, [board, banned, paused, firstMove, turn, game.settings.candidatePanel, showHints]);

  const [progress, setProgress] = useState<{ board: number[][]; turn: PieceColor; evaluation: SearchEvaluation } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{board:number[][]; turn:PieceColor; message:string} | null>(null);
  const [forecast, setForecast] = useState<{
    board: number[][]; turn: PieceColor; computer: boolean; started: number; source: Sample['source']; timing?: SearchTiming; evaluation?: SearchEvaluation; name: string; from: GridPoint; to: GridPoint;
  } | null>(null);
  useEffect(() => {
    if (paused || !firstMove || (!computer && !game.settings.predictionArrow)) return;
    let active = true;
    const started = performance.now();
    const budget = computer && game.settings.moveTimeMs === 60000 ? 60000 : 5000;
    const deepSearch = budget === 60000;
    const deadline = Date.now() + budget + 250;
    const controller = new AbortController();
    function publish(reply: { from: GridPoint; to: GridPoint }, evaluation?: SearchEvaluation, timing?: SearchTiming, source: Sample['source'] = 'backup') {
      if (!active) return;
      active = false;
      const { from, to } = reply;
      const name = moveToString({ fx: from.col, fy: from.row, tx: to.col, ty: to.row, piece: board[from.row][from.col] });
      setForecast({ board, turn, computer, name, from, to, evaluation, started, timing, source });
    }
    if (computer && firstMove.only) {
      publish(firstMove, undefined, undefined, 'forced');
      return;
    }
    const cpp = computer && usesCpp;
    const watchdog = computer ? setTimeout(() => {
      if (cpp) controller.abort();
      else publish(firstMove);
    }, budget + (cpp ? 6000 : 350)) : undefined;
    const timer = setTimeout(async () => {
      setProgress(null);
      setFailure(null);
      try {
        let reversible;
        if (cpp && pieces.length<=4) {
          let i=game.history.length;
          let expected=turn;
          while(i>0) {
            const step=game.history[i-1];
            if(step.turn===expected || step.before[step.move.to.row][step.move.to.col]) break;
            expected=step.turn;
            --i;
          }
          const suffix=game.history.slice(i);
          reversible={origin:(suffix[0]?.before ?? board).map(row=>row.map(n=>n.toString(16)).join('')).join('/'),
            first:expected,moves:suffix.map(({move:{from,to}})=>''+from.col+from.row+to.col+to.row)};
        }
        const input: Input = { board, reversible, banned, red: turn === 'red', history: game.history.map(step => step.hash),
          deepSearch, timeMs: budget, cppThreads: game.settings.cppThreads, moveDeadline: computer ? deadline : undefined };
        const { best, timing } = cpp ? await requestCpp(input, controller.signal) : await requestAnalysis('move', input, computer ? evaluation => {
            if (active) setProgress({ board, turn, evaluation });
          } : undefined, controller.signal);
        if (!active) return;
        let evaluation: SearchEvaluation | undefined;
        let reply: { from: GridPoint; to: GridPoint } = firstMove;
        if (best) {
          const from = { col: best.fx, row: best.fy };
          const to = { col: best.tx, row: best.ty };
          if (pieces.some(p => p.color === turn && same(p.at, from)) && targets(rules, from, bans).some(p => same(p, to))) {
            reply = { from, to };
            evaluation = { score: best.score, depth: best.depth };
          }
        }
        if (cpp && !evaluation) throw Error('C++ 返回的着法未通过棋规校验');
        publish(reply, evaluation, timing, evaluation ? (timing.graph ? 'graph' : best.book ? 'book' : best.depth ? 'search' : 'static') : 'backup');
      } catch (error) {
        if (active && !cpp && computer) publish(firstMove);
        if (active && cpp) setFailure({board,turn,message:controller.signal.aborted ? 'C++ 搜索超时' :
          error instanceof TypeError ? '无法连接 C++ 引擎服务' : error instanceof Error ? error.message : 'C++ 服务异常'});
      } finally { clearTimeout(watchdog); }
    }, 250);
    return () => { active = false; clearTimeout(timer); clearTimeout(watchdog); controller.abort(); };
  }, [board, banned, bans, computer, firstMove, game.history, game.settings.moveTimeMs, game.settings.cppThreads, game.settings.predictionArrow, paused, pieces, rules, turn, attempt]);

  useEffect(() => {
    if (!firstMove || !computer || paused || !forecast?.computer || forecast.board !== board || forecast.turn !== turn) return;
    const timer = setTimeout(() => {
      const sample: Sample = { ply: game.history.length + 1, turn, name: forecast.name,
        board: board.map(row => row.map(piece => piece.toString(16)).join('')).join('/'),
        totalMs: Math.round(performance.now() - forecast.started), source: forecast.source,
        depth: forecast.evaluation?.depth ?? 0, timing: forecast.timing };
      setGame(current => current === game ? move(current, forecast.from, forecast.to,
        { name: forecast.name, turn, evaluation: forecast.evaluation, sample }) : current);
    }, 0);
    return () => clearTimeout(timer);
  }, [board, computer, firstMove, forecast, game, paused, turn]);

  function press(at: GridPoint) {
    if (paused || computer || !firstMove) return;
    const own = pieces.some(p => p.color === turn && same(p.at, at));
    setGame(current => {
      if (current !== game) return current;
      if (own) return { ...game, selected: selected && same(selected, at) ? null : at };
      if (selected && legalTargets.some(p => same(p, at))) return move(game, selected, at);
      return game;
    });
  }

  function apply(settings: Settings, side: PieceColor, fresh: boolean) {
    if(settings.predictionArrow!==line.settings.predictionArrow)
      void AsyncStorage.setItem('xiangqi.prediction-arrow',settings.predictionArrow?'on':'off').catch(()=>{});
    if(settings.candidatePanel!==line.settings.candidatePanel)
      void AsyncStorage.setItem('xiangqi.candidate-panel',settings.candidatePanel?'on':'off').catch(()=>{});
    setCursor(null);
    setGame(current => fresh ? { ...initialGame(settings, side), samples: current.samples } :
      { ...current, selected: null, turn: side, settings });
  }

  function exportRecord() {
    const origin = line.history[0] ?? line;
    const setup = origin.pieces === INITIAL_PIECES ? undefined :
      encode(origin.pieces).map(row=>row.map(n=>n.toString(16)).join('')).join('/');
    return JSON.stringify({ setup, initialTurn: origin.turn, format: 'xiangqi-record', version: 1, cursor: cursor ?? line.history.length,
      turn: line.turn, moves: line.history.map(({ turn, move: { from, to } }) =>
        [turn, from.col, from.row, to.col, to.row]) });
  }

  function importRecord(text: string) {
    if (text.length > 512000) throw new Error('棋谱文件过大');
    let data;
    try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('棋谱不是有效的 JSON 文件'); }
    if (data?.format !== 'xiangqi-record' || data.version !== 1 || !Array.isArray(data.moves) ||
      data.moves.length > 4096 || !['red','black'].includes(data.turn) || !Number.isInteger(data.cursor) ||
      data.cursor < 0 || data.cursor > data.moves.length) throw new Error('棋谱格式或步数无效');
    const first = data.initialTurn ?? data.moves[0]?.[0] ?? data.turn;
    if (first !== 'red' && first !== 'black') throw Error('先行方无效');
    let restored = initialGame(line.settings, first);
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
      const bans = repetitionBans(restored.history, restored.pieces, board, side);
      if (!restored.pieces.some(p => p.color === side && p.kind === 'king') ||
        !board[y][x] || (board[y][x] < 8) !== (side === 'red') ||
        bans.has(moveKey(x,y,tx,ty)) || !canMove(board.slice().reverse(),9-y,x,9-ty,tx)) throw error();
      restored = move({ ...restored, turn: side }, { col:x, row:y }, { col:tx, row:ty });
    }
    setGame({ ...restored, turn: data.turn });
    setCursor(data.cursor);
  }

  function continueHere() {
    setGame({ ...game, selected: null });
    setCursor(null);
  }

  function undo() {
    setGame(current => {
      const { history } = current;
      const index = undoIndex(current);
      if (index < 0) return current;
      const { pieces, turn } = history[index];
      return { ...current, pieces, turn, selected: null, history: history.slice(0, index) };
    });
  }

  const side = turn === 'red' ? '红方' : '黑方';
  const checkNotice = useMemo(() => {
    if (draw) return null;
    if (legalMove) return inCheck ? '将军' as const : null;
    if (!pieces.some(p => p.color === turn && p.kind === 'king')) return null;
    if (bans.size && findMove(pieces, rules, turn, new Map())) return null;
    return inCheck ? '绝杀' as const : '困毙' as const;
  }, [draw, legalMove, inCheck, pieces, turn, bans, rules]);
  const status = draw ? '和棋 · ' + ({threefold:'三次重复局面','60 non-capture plies':'连续60手未吃子','no attacking material':'双方均无攻击子力'}[draw]) : !firstMove ? (turn === 'red' ? '黑方胜' : '红方胜') + (checkNotice ? ' · ' + side + '被' + checkNotice : '')
    : computer ? side + '思考中…' : inCheck ? side + '被将军，请应将' : side + '走棋';
  const candidates = analysis?.board === board && analysis.turn === turn ? analysis.moves : [];
  const previous = game.history[undoIndex(game)];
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
    setGame({...initialGame(line.settings, side), pieces});
  }
  return { state, checkNotice, startSetup, press, exportRecord, importRecord, continueHere, cursor, setCursor,
    engineError: computer && !paused && failure?.board === board && failure.turn === turn ? failure.message : null,
    retry: () => { setFailure(null); setAttempt(n => n+1); },
    length: line.history.length, notation, lastName: notation[game.history.length - 1]?.name,
    status: bans.size ? status + ' · ' + [...new Set(bans.values())].join('/') + '须变着' : status, apply, undo,
    liveEvaluation: computer && !paused && progress?.board === board && progress.turn === turn ? progress.evaluation : null,
    lastAI: game.history.slice().reverse().find(step => step.computer)?.aiReport,
    samples: game.samples, candidates, finished: !firstMove,
    prediction: game.settings.predictionArrow && !paused && firstMove && forecast?.board === board && forecast.turn === turn ? forecast : null,
    undoReturnsToAI: !!previous && game.settings[previous.turn] === 'ai',
    canUndo: game.history.length > 0, settings: game.settings, turn, showHints };
}
