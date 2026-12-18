import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useMemo, useRef, useState } from 'react';
import { basicCanMove, canMove, isCheck } from './engine/ChessPieceRule';
import { moveToString } from './engine/chess-ai';
import { cloudMoveAllowed, drawReason, reversibleHistory } from './engine/draw';
import { repetitionBans } from './engine/repetition';
import { chooseSelfplayOpening, openingMoveCode, selfplayOpeningMove } from './engine/selfplay-opening';
import type { Input, Jobs, SearchTiming, SearchEvaluation } from './analysisJobs';
import { iosCloudBook, requestAnalysis, requestCpp, requestPikafish, requestPonder, searchHintToDepth, usesCpp, usesPikafish } from './analysisClient';
import { choosePonderReply, legalSearchMove, runPonder } from './ponder';
import { cloudBookPhase } from './cloudBook';
import type { EndgameLookup } from './endgame/library';
import { supportsTablebase } from './endgame/tablebase';
import { effectiveMoveTimeMs, quickMoveMs, selfplayDelayMs, waitForTurnTime } from './moveTime';
import { analysisEngineName, analysisEngineSetting, hasIndependentScore, requestAnalysisScore, runEngineCandidateAnalysis, type AnalysisEngine } from './analysisEngine';
import { engineLabels, engineSettings, gameEngine, searchGameMove, usesOpeningBooks } from './gameEngine';
import { deepenHint } from './hintSearch';
import { formatHint, rankCandidates, type HintResult, type RankedMove } from './candidateMoves';
import type { GridPoint, Piece, PieceColor } from './types';

import { encode, validateSetup } from './setup';
import { legalTargetsFor as targets, resolveBoardPress, samePoint as same } from './studyInput';
import { useGameAudio } from './useGameAudio';
import { maxRecordChars, updatedAnnotations, type GameRecord } from './recordFormat';

import { type Settings, type Sample, type Game, type SavedSession, newGameId, initialGame, rematchWithSwappedEngines, move, ponderChildInput, findMove, type CheckLabel, boardNotice, undoIndex, serializeRecord, readGameRecord, restoreGameSession, endgameMatch, finalPositionResult, annotationsThrough, undoGameMove, gameAtPly, defaultSettings } from './core/position';
export { type Settings, rematchWithSwappedEngines, advancePosition, ponderChildInput, findMove, reviewCheckNotice, serializeRecord, readGameRecord, restoreGameSession, advanceStudyReview, restoreGameRecord, endgameMatch, undoGameMove } from './core/position';

type Lookup = (...args: Parameters<EndgameLookup>) => ReturnType<EndgameLookup> | Promise<ReturnType<EndgameLookup>>;

export function useGame(externallyPaused: boolean, localEndgame?: Lookup) {
  const [line, setGame] = useState(() => initialGame(defaultSettings, 'red'));
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  useEffect(() => {
    let active = true;
    async function restore() {
      const keys = ['xiangqi.session.v1','xiangqi.preferences','xiangqi.music','xiangqi.soundEffects','xiangqi.candidate-panel','xiangqi.prediction-arrow'];
      const [raw,prefs,music,sounds,panel,arrow] = await Promise.all(keys.map(key=>AsyncStorage.getItem(key)));
      const session = raw ? JSON.parse(raw) : null;
      const preferences = prefs ? JSON.parse(prefs) : {};
      const base = { ...defaultSettings, candidatePanel:panel==='on', predictionArrow:arrow==='on',
        music:music==='on', soundEffects:sounds!=='off', ...preferences, ...engineSettings(preferences),
        ...analysisEngineSetting(preferences) };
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
  const humanVsAI = game.settings.red !== game.settings.black;
  const engine = gameEngine(game.settings, turn);
  const books = usesOpeningBooks(game.settings, turn);
  const ponder = humanVsAI && engine !== 'js' && engine !== 'pikafish' && usesCpp && game.settings.ponder === true;
  const moveBudget = effectiveMoveTimeMs(game.settings);
  const searchPosition = useMemo(() => ({
    id: game.id, board, turn, history: game.history, computer, selfplay, opening: game.selfplayOpening,
    budget: moveBudget, threads: game.settings.cppThreads,
    ponder, engine, books,
    localEndgame: game.settings.localEndgame !== false,
    cloudOpening: game.settings.cloudOpening === true, cloudEndgame: game.settings.cloudEndgame === true,
  }), [game.id, board, turn, game.history, computer, selfplay, game.selfplayOpening, moveBudget, game.settings.cppThreads,
    game.settings.cloudOpening, game.settings.cloudEndgame, game.settings.localEndgame, ponder, engine, books]);
  const [hintRequest,setHintRequest] = useState<{position:typeof searchPosition; retry:number} | null>(null);
  const manualHint = hintRequest?.position === searchPosition;
  const showHints = (game.settings.hints || manualHint) && !computer && !!firstMove;
  const deepHints = showHints && humanVsAI;
  const showCandidatePanel = game.settings.candidatePanel && !!firstMove;
  const quickCandidates = showCandidatePanel || (showHints && !deepHints);
  const [analysis, setAnalysis] = useState<{
    position: typeof searchPosition; moves: RankedMove[];
  } | null>(null);
  // The candidate panel and the score line each use their own independent
  // analysis search. Neither follows the playing AI's redEngine/blackEngine
  // choice, and the score never reads the result of a playing search.
  const analysisChoice = game.settings.analysisEngine;
  const independentScore = hasIndependentScore(analysisChoice);
  const analysisNeeded = quickCandidates || (game.settings.showScore && !independentScore);
  useEffect(() => {
    if (paused || !firstMove || !analysisNeeded) return;
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      // Native candidate ranking shares the UI thread with delivery of the AI move.
      const timeMs = computer && !selfplay ? Math.min(80, Math.floor(moveBudget / 5)) : 800;
      try {
        // The scheduler publishes after the quick scan and after every
        // finished root move; aborting this effect stops the loop before the
        // next single-PV request is sent.
        await runEngineCandidateAnalysis(analysisChoice, {board, banned, red: turn === 'red', timeMs,
          ...(analysisChoice === 'pikafish' ? {history: game.history.map(step => step.hash),
            reversible: reversibleHistory(board, turn, game.history)} : {})},
        moves => { if (active) setAnalysis({ position:searchPosition, moves }); }, controller.signal);
      } catch { /* Keep the previous ranking when a speculative search fails. */ }
    }, computer && !selfplay ? 0 : 245);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [board, banned, paused, firstMove, turn, analysisNeeded, analysisChoice, searchPosition, computer, selfplay,
    moveBudget, game.history]);

  // A dedicated single-PV search for the on-board score: only the current
  // position is evaluated, at its own budget (default 1000 ms -> ~20 layers).
  // This is the reference value that can later judge another engine's moves.
  const [score, setScore] = useState<{
    position: typeof searchPosition; score: number; depth: number;
  } | null>(null);
  useEffect(() => {
    if (paused || !firstMove || !game.settings.showScore || !independentScore) return;
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await requestAnalysisScore(analysisChoice, {board, banned, red: turn === 'red',
          history: game.history.map(step => step.hash),
          reversible: reversibleHistory(board, turn, game.history)}, controller.signal);
        if (active && result) setScore({position: searchPosition, ...result});
      } catch { /* Keep the previous score when a speculative search fails. */ }
    }, computer && !selfplay ? 0 : 245);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [board, banned, paused, firstMove, turn, game.settings.showScore, independentScore, analysisChoice,
    searchPosition, computer, selfplay, game.history]);

  const [hint, setHint] = useState<(HintResult & { position: typeof searchPosition }) | null>(null);
  const hintRetry = manualHint ? hintRequest.retry : 0;
  useEffect(() => {
    if (!deepHints || paused || background) return;
    const controller = new AbortController();
    const {board, turn, history, threads} = searchPosition;
    const input: Input = {board, red:turn==='red', banned, cppThreads:threads, book:false, ply:history.length,
      history:history.map(step => step.hash), reversible:reversibleHistory(board, turn, history)};
    void deepenHint(input, controller.signal, (result, target) => {
      const {fx, fy, tx, ty, depth, score, proven, solved} = result;
      const from = {col:fx,row:fy}, to = {col:tx,row:ty};
      if (!pieces.some(p => p.color === turn && same(p.at, from)) || !targets(rules, from, bans).some(p => same(p, to)))
        throw Error('提示着法未通过棋规校验');
      const name = moveToString({fx,fy,tx,ty,piece:board[fy][fx]});
      setHint({position:searchPosition, target, proven, move:{from,to,name,depth,score,solved}});
    }, searchHintToDepth, analysisChoice).catch(() => {
      if (!controller.signal.aborted) setHint(current => ({
        ...(current?.position === searchPosition ? current : {}), position:searchPosition,
        error:analysisChoice === 'cpp' ? 'C++ 深度提示不可用，点「提示」重试' : '搜索中断，点「提示」重试',
      }));
    });
    return () => controller.abort();
  }, [deepHints, paused, background, searchPosition, banned, bans, pieces, rules, hintRetry, analysisChoice]);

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

  // With a panel or hint, the arrow follows the current top row. Only an
  // arrow displayed on its own needs a separate forecast search.
  const standaloneForecast = !computer && game.settings.predictionArrow && !quickCandidates && !deepHints;
  useEffect(() => {
    if (paused || !firstMove || (!computer && !standaloneForecast)) return;
    let active = true;
    const started = performance.now();
    const budget = computer ? searchPosition.budget : 5000;
    const humanMatch = computer && !selfplay;
    const deepSearch = budget >= 30000;
    const {engine, books} = searchPosition;
    const canProbe = computer && books && searchPosition.localEndgame;
    const selfplayDeadline = selfplay && books ? Date.now() + selfplayDelayMs + budget : undefined;
    const controller = new AbortController();
    const waitUntil = (ms: number) => waitForTurnTime(started, ms, controller.signal);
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
            current.pieces !== pieces || current.turn !== turn || current.settings[turn] !== 'ai' ||
            gameEngine(current.settings, turn) !== engine || usesOpeningBooks(current.settings, turn) !== books ||
            (current.settings.localEndgame !== false) !== searchPosition.localEndgame) return current;
        const sample: Sample = { ply: current.history.length + 1, turn, name, board: encoded,
          totalMs: Math.round(performance.now() - started), moveBudgetMs: budget, source, timing,
          depth: source==='book' ? undefined : evaluation?.depth ?? 0 };
        return move(current, from, to, { name, turn, evaluation, sample });
      });
    }
    const cached = prepared.current;
    const reply = computer && searchPosition.ponder && cached?.history === game.history &&
      gameEngine(cached.settings, turn) === engine &&
      effectiveMoveTimeMs(cached.settings) === budget && cached.settings.cppThreads === searchPosition.threads &&
      (cached.settings.localEndgame !== false) === searchPosition.localEndgame &&
      !!cached.settings.cloudOpening === searchPosition.cloudOpening && !!cached.settings.cloudEndgame === searchPosition.cloudEndgame
      ? cached.reply : undefined;
    const pre = reply?.best;
    const legalPrepared = pre && legalSearchMove({board, red:turn==='red', banned}, pre);
    function backup() {
      if (legalPrepared && pre && reply) {
        publish(legalPrepared, {score:pre.score,depth:pre.depth},
          {...reply.timing, ponderMs:reply.timing.searchMs}, reply.timing.graph ? 'graph' : 'search');
      } else if (firstMove) publish(firstMove);
    }
    const timer = setTimeout(async () => {
      if (!active) return;
      setProgress(null);
      setFailure(null);
      try {
        if (computer && firstMove.only && engine === 'auto') {
          if (await waitUntil(quickMoveMs)) publish(firstMove, undefined, undefined, 'forced');
          return;
        }
        const local = canProbe ? await localEndgame?.(board,turn,game.history,banned) : undefined;
        if (!active || controller.signal.aborted) return;
        if (local?.outcome !== undefined) {
          if (!await waitUntil(quickMoveMs)) return;
          const [fx,fy,tx,ty] = Array.from(local.code,Number);
          publish({from:{col:fx,row:fy}, to:{col:tx,row:ty}},undefined,{path:'local',budget,localOutcome:local.outcome,
            ...(local.distance===undefined ? {} : {tablebase:{outcome:local.outcome,distance:local.distance,proofNodes:local.proofNodes}}),
            ...(local.proofNodes ? {nodes:local.proofNodes,workers:1} : {})},'book');
          return;
        }
        const tablebase = canProbe && !banned.length && supportsTablebase(board,turn);
        // Web can also find a local table move in the C++ service. Start that probe
        // early, but keep the usual self-play pace for everything else.
        const earlyProbe = selfplay && tablebase && Platform.OS === 'web';
        if (selfplay && !earlyProbe && !await waitUntil(selfplayDelayMs)) return;
        const lookup = computer && books && (searchPosition.cloudOpening || searchPosition.cloudEndgame) && !banned.length ? iosCloudBook : null;
        const reversible = computer ? reversibleHistory(board, turn, game.history) : undefined;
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
        const webCloudBook = Platform.OS === 'web' && computer && books && (searchPosition.cloudOpening || searchPosition.cloudEndgame)
          ? cloudBookPhase({board, ply:game.history.length, opening:searchPosition.cloudOpening, endgame:searchPosition.cloudEndgame})
          : null;
        const bookMove = selfplay && books && !webCloudBook && selfplayOpeningMove(searchPosition.opening, game.history, board, turn, bans);
        if (bookMove) {
          publish(bookMove, undefined, undefined, 'book');
          return;
        }
        const input: Input = { board, reversible, banned, red: turn === 'red', ply: game.history.length, history: game.history.map(step => step.hash),
          tablebase:tablebase || undefined,
          endgameHint:local?.key,
          book: books && !selfplay, cloudBook: webCloudBook ?? undefined, deepSearch, timeMs: searchBudget,
          cppThreads: game.settings.cppThreads, moveDeadline: earlyProbe ? Date.now() + searchBudget : selfplayDeadline,
          gameplaySearch: computer && (humanMatch || !books) };
        const result = computer ? await searchGameMove(engine, input, controller.signal, usesCpp ? requestCpp : null,
          (position, signal) => requestAnalysis('move', position, evaluation => {
            if (active && !signal.aborted) setProgress({position:searchPosition, evaluation});
          }, signal), usesPikafish ? requestPikafish : null) : await requestAnalysis('move', input, undefined, controller.signal);
        if (!active) return;
        const {best,timing} = choosePonderReply(result,legalPrepared ? reply : undefined);
        const legal = legalSearchMove(input, best);
        if (!best || !legal) throw Error('引擎未返回合法着法');
        if (timing.tablebase || earlyProbe) {
          if (!await waitUntil(timing.tablebase ? quickMoveMs : selfplayDelayMs)) return;
        }
        if (timing.book || timing.tablebase) publish(legal, undefined, timing, 'book');
        else publish(legal, { score: best.score, depth: best.depth }, timing,
          timing.graph ? 'graph' : best.book ? 'book' : best.depth ? 'search' : 'static');
      } catch (error) {
        if (!active || controller.signal.aborted || !computer) return;
        if (engine === 'auto') { backup(); return; }
        setProgress(null);
        const side = turn === 'red' ? '红方' : '黑方';
        const message = error instanceof Error ? error.message : '搜索失败';
        const name = engineLabels[engine];
        setFailure({position:searchPosition, message:`${side} ${name} 引擎不可用。${message}。请重试或在设置中切换引擎。`});
      }
    }, computer ? 0 : selfplayDelayMs);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [board, banned, bans, computer, firstMove, game.history, game.settings.cppThreads, standaloneForecast, paused, pieces, turn, attempt, selfplay, searchPosition, localEndgame]);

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
  function setAnalysisEngine(analysisEngine: AnalysisEngine) {
    setGame(current => ({ ...current, settings: { ...current.settings, analysisEngine } }));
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
      const comparison = settings.red==='ai' && settings.black==='ai' && !usesOpeningBooks(settings, side);
      return { ...initialGame(settings, side, chooseSelfplayOpening(previous)), created:true, samples: comparison ? [] : current.samples };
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
  const checkNotice = useMemo<CheckLabel|null>(() => {
    if (game.resigned) return null;
    if (draw) return '和棋';
    return boardNotice(pieces,rules,turn,bans,!!legalMove,inCheck);
  }, [game.resigned, draw, legalMove, inCheck, pieces, turn, bans, rules]);
  useGameAudio(line.settings.music, line.settings.soundEffects, line.sound, cursor === null && checkNotice === '绝杀');
  const status = game.resigned ? (game.resigned==='red'?'黑方胜 · 红方认输':'红方胜 · 黑方认输') : draw ? '和棋 · ' + ({threefold:'三次重复局面','60 non-capture plies':'连续60手未吃子','no attacking material':'双方均无攻击子力'}[draw]) : !firstMove ? (turn === 'red' ? '黑方胜' : '红方胜') + (checkNotice ? ' · ' + side + '被' + checkNotice : '')
    : computer ? side + '思考中…' : inCheck ? side + '被将军，请应将' : side + '走棋';
  const currentHint = deepHints && hint?.position === searchPosition ? hint : null;
  const candidates = useMemo(() => {
    if (!firstMove) return [];
    const quick = quickCandidates && analysis?.position === searchPosition ? analysis.moves : [];
    const reviewed = searchPosition.ponder && pondered?.position === searchPosition ? pondered.lines.map(line => line.move) : [];
    return rankCandidates(quick, reviewed, currentHint);
  }, [firstMove, quickCandidates, analysis, searchPosition, pondered, currentHint]);
  const recommendation = candidates[0];
  const hintText = formatHint(recommendation, currentHint);
  const prediction = standaloneForecast && forecast?.position === searchPosition ? forecast : recommendation;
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
  function startEndgame(record: GameRecord, player: PieceColor) {
    const next = endgameMatch(record, player, line.settings);
    setCursor(null);
    setGame(next);
  }
  return { archived:line.archived, markArchived:(id:string)=>setGame(g=>g.id===id?{...g,archived:true}:g), hasSession:Boolean(line.created || line.history.length), ready, storageError, body, started:line.started, updated:line.updated, resign:(side:PieceColor)=>setGame(g=>({...g,resigned:side,updated:Date.now()})), id: line.id, state, checkNotice, startSetup, press, exportRecord, importRecord, continueHere, cursor, setCursor,
    engine, startEndgame, engineError: computer && !paused && failure?.position === searchPosition ? failure.message : null,
    rematch: selfplay && cursor === null && !firstMove && line.settings.redEngine !== line.settings.blackEngine
      ? () => { setCursor(null); setGame(rematchWithSwappedEngines(line)); } : null,
    retry: () => { setFailure(null); setAttempt(n => n+1); }, setAnalysisEngine,
    length: line.history.length, notation, annotations:line.annotations, setAnnotation, lastName: notation[game.history.length - 1]?.name,
    status: invalidMove?.board===board && firstMove ? (inCheck?'请先应将':'不符合走棋规则') :
      bans.size ? status + ' · ' + [...new Set(bans.values())].join('/') + '须变着' : status, apply, undo, flipBoard,
    liveEvaluation: computer && !paused && progress?.position === searchPosition ? progress.evaluation : null,
    // A pending search may show this game's last score, always from its original side to move.
    // Terminal positions have a result and will never receive another score.
    analysisScore: !firstMove || !game.settings.showScore ? null : independentScore
      ? score && score.position.id === searchPosition.id && Number.isFinite(score.score)
        ? {score: score.score, depth: score.depth, engine: analysisEngineName(analysisChoice),
          turn: score.position.turn, previous: score.position !== searchPosition}
        : null
      : analysis?.position === searchPosition && analysis.moves.length
        ? {score: analysis.moves[0].score, depth: analysis.moves[0].depth, engine: '本地快评', turn, previous: false}
        : null,
    lastAI: game.history.slice().reverse().find(step => step.computer)?.aiReport,
    samples: game.samples, candidates, showCandidatePanel, finished: !firstMove,
    prediction: !paused && !computer && firstMove && (manualHint || game.settings.predictionArrow) ? prediction ?? null : null,
    undoReturnsToAI: !!previous && game.settings[previous.turn] === 'ai',
    requestHint:()=>setHintRequest({position:searchPosition, retry:hintRetry + (currentHint?.error ? 1 : 0)}),
    canUndo: !!previous, settings: game.settings, turn, showHints, hintText };
}
