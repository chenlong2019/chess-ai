import { cloudMoveAllowed } from '../engine/draw.js';
import { moveKey } from '../engine/repetition.js';
import type { Annotations, GameRecord, GameResult, RecordMove } from '../recordFormat';
import type { GridPoint, PieceColor } from '../types';

/** XYXY, measured from Black's upper-left corner, including leading zeroes. */
export type Branch = [parent: number, start: number, moves: string];
export interface Study {
  number: number;
  setup: string;
  turn: PieceColor;
  result: GameResult;
  main: string;
  branches?: Branch[];
}
export interface Pack {
  version: 1;
  name: string;
  sha256: string;
  studies: Study[];
  proofs?: Proofs;
  /** Certified first-move results for questions whose root is still open. */
  successors?: Record<string, Record<string, Outcome>>;
}
export interface Notes {
  title: string;
  main?: Annotations;
  branches?: (Annotations | null)[];
}
/** At a fresh start only. All outcomes use the FIRST player's perspective. */
export type Outcome = -1 | 0 | 1;
export interface Proof {
  /** All moves were additionally certified through the XQT reader. */
  tablebase?: true;
  outcome: Outcome;
  best: string;
  moves: Record<string, Outcome>;
  complete: boolean;
  /** A position taken from inside a line, judged with a fresh rule history. */
  source?: {number:number; line:number; ply:number};
}
export type Proofs = Record<string, Proof>;
export type Objective = 'win' | 'draw' | 'study';
export interface Problem {
  id: string;
  /** Used for sampling only. Progress and original lines stay separate. */
  readonly symmetryKey: string;
  study: Study;
  /** Multiple source numbers can describe one diagram. Progress belongs to the diagram. */
  aliases?: number[];
  title: string;
  category: string;
  pieces: number;
  objective: Objective;
  firstMoves: string[];
  mainMoves: string[];
  proof?: Proof;
  successors?: Record<string, Outcome>;
}

export function positionKey(setup: string, turn: PieceColor) {
  return (turn === 'red' ? 'r' : 'b') + setup;
}

export function problemKey({study, proof}: Problem) {
  const source = proof?.source;
  return source ? `${study.number}.${source.line}.${source.ply}` : String(study.number);
}

export function opposite(turn: PieceColor) {
  return turn === 'red' ? 'black' : 'red';
}

export function readBoard(setup: string) {
  return setup.split('/').map(row => Array.from(row, p => parseInt(p, 16)));
}

export function moveCode(move: RecordMove) {
  return move.slice(1).join('');
}

export function afterMove(setup: string, code: string) {
  // The '/' separators put the first square of each rank at a multiple of ten.
  const from = 10 * Number(code[1]) + Number(code[0]);
  const to = 10 * Number(code[3]) + Number(code[2]);
  const cleared = setup.slice(0, from) + '0' + setup.slice(from + 1);
  return cleared.slice(0, to) + setup[from] + cleared.slice(to + 1);
}

export function compactStudy(record: GameRecord, number: number): Study {
  if (!record.setup || !record.moves.length) throw Error('残局需要起始棋盘和参考着法');
  const encode = (moves: RecordMove[]) => moves.map(moveCode).join('');
  const branches = record.variations?.map(({ parent, start, moves }): Branch => [parent, start, encode(moves)]);
  return { number, setup: record.setup, turn: record.initialTurn ?? record.moves[0][0], result: record.result ?? '*',
    main: encode(record.moves), ...(branches?.length ? {branches} : {}) };
}

export function studyRecord(study: Study, notes?: Notes): GameRecord {
  const {setup, turn, main, branches, result} = study;
  const side = (ply: number) => ply % 2 ? opposite(turn) : turn;
  function expand(line: string, start: number) {
    const moves: RecordMove[] = [];
    for (let i = 0; i < line.length; i += 4) {
      moves.push([side(start + i / 4), +line[i], +line[i+1], +line[i+2], +line[i+3]]);
    }
    return moves;
  }
  return {format:'xiangqi-record', version:1, setup, initialTurn:turn, turn:side(main.length / 4), cursor:0,
    moves:expand(main, 0), result, annotations:notes?.main,
    variations:branches?.map(([parent, start, line], i) => ({parent, start, moves:expand(line, start),
      annotations:notes?.branches?.[i] ?? undefined}))};
}

const pieceNames = ['车马炮兵相仕', '车马炮卒象士'];
const codes = ['126734', '89deab'];
const amounts = ['', '', '双', '三', '四', '五'];
function describe(setup: string, black: boolean) {
  const index = Number(black);
  const counts = Array.from(codes[index], code => setup.split(code).length - 1);
  const material = counts.map((n,i) => n ? amounts[n] + pieceNames[index][i] : '').join('');
  const category = counts.slice(0,4).map((n,i) => n ? pieceNames[0][i] : '').join('');
  return { material:material || (black ? '将' : '帅'), category:counts[0] === 2 ? '双车' : category || '防守' };
}

export function referenceOutcome(study: Study): Outcome | undefined {
  if (study.result === '*') return undefined;
  if (study.result === '1/2-1/2') return 0;
  return (study.result === '1-0') === (study.turn === 'red') ? 1 : -1;
}

function include(list: string[], value: string) {
  if (!list.includes(value)) list.push(value);
}

/** Keep all recorded continuations. A variation may demonstrate a losing move. */
interface Continuations { main: string[]; variations: string[] }
export function indexStudies(studies: readonly Study[], onVisit?: (id:string, number:number, line:number, ply:number) => void) {
  const positions = new Map<string, Continuations>();
  const leaves = new Set<string>();
  let plies = 0, pairs = 0;
  for (const study of studies) {
    // Parent lines precede their children. Only traverse the suffix below each fork.
    const paths: string[][] = [];
    function visit(parent: number, start: number, line: string, main: boolean) {
      let setup = main ? study.setup : paths[parent + 1][start];
      let turn = start % 2 ? opposite(study.turn) : study.turn;
      const path: string[] = [];
      for (let i = 0; i < line.length; i += 4) {
        path[start + i/4] = setup;
        const id = positionKey(setup, turn);
        onVisit?.(id, study.number, paths.length - 1, start + i/4);
        let next = positions.get(id);
        if (!next) {
          next = {main:[], variations:[]};
          positions.set(id, next);
        }
        const code = line.slice(i, i+4);
        if (!next.main.includes(code) && !next.variations.includes(code)) pairs++;
        include(main ? next.main : next.variations, code);
        setup = afterMove(setup, code);
        turn = opposite(turn);
        plies++;
      }
      leaves.add(positionKey(setup, turn));
      paths.push(path);
    }
    visit(-1, 0, study.main, true);
    for (const [parent, start, line] of study.branches ?? []) visit(parent, start, line, false);
  }
  for (const id of leaves) if (positions.has(id)) leaves.delete(id);
  return {positions, plies, pairs, total:positions.size + leaves.size};
}

export function createLibrary(pack: Pack) {
  if (pack.version !== 1) throw Error('不支持的残局库版本');
  const proofs = pack.proofs ?? {};
  const byId = new Map<string, Problem>();
  let maxPieces = 0;
  function add(study: Study) {
    const {setup, turn} = study;
    const id = positionKey(setup, turn);
    let problem = byId.get(id);
    if (!problem) {
      const player = describe(setup, turn === 'black');
      const defender = describe(setup, turn === 'red');
      const pieces = setup.replace(/[0/]/g, '').length;
      maxPieces = Math.max(pieces, maxPieces);
      const proof = proofs[id];
      const outcome = proof?.outcome ?? referenceOutcome(study);
      problem = {id, study, title:player.material + ' 对 ' + defender.material, category:player.category, pieces,
        get symmetryKey() {
          const swap = turn === 'black';
          const direct = swap ? orient(setup,turn,false,true).id : id;
          const mirror = orient(setup,turn,true,swap).id;
          return direct < mirror ? direct : mirror;
        },
        objective:outcome === 1 ? 'win' : outcome === 0 ? 'draw' : 'study', firstMoves:[], mainMoves:[], proof,
        successors:proof ? undefined : pack.successors?.[id]};
      byId.set(id, problem);
    } else {
      (problem.aliases ??= []).push(study.number);
      if (!problem.proof && referenceOutcome(problem.study) !== referenceOutcome(study)) problem.objective = 'study';
    }
    if ((problem.proof?.source?.line ?? -1) === -1) include(problem.mainMoves, study.main.slice(0,4));
    include(problem.firstMoves, study.main.slice(0,4));
    for (const [,start,line] of study.branches ?? []) if (!start) include(problem.firstMoves, line.slice(0,4));
    return problem;
  }
  pack.studies.forEach(add);
  const problems = [...byId.values()];
  const byNumber = new Map(pack.studies.map(study => [study.number, study]));
  for (const [id,{source}] of Object.entries(proofs)) {
    if (!source || byId.has(id)) continue;
    const origin = byNumber.get(source.number);
    if (!origin || (source.line !== -1 && !origin.branches?.[source.line])) throw Error('残局题来源无效');
    const branch = origin.branches?.[source.line];
    const main = (branch?.[2] ?? origin.main).slice((source.ply - (branch?.[1] ?? 0)) * 4);
    const item = add({number:source.number, turn:id[0] === 'r' ? 'red' : 'black', setup:id.slice(1), result:'*', main});
    // Only count continuations from this source line. An identical diagram in
    // a different game is not part of the original variation being studied.
    for (const [parent,start,line] of origin.branches ?? []) {
      if (parent === source.line && start === source.ply) include(item.firstMoves,line.slice(0,4));
    }
  }
  const byKey = new Map([...byId.values()].map(item=>[problemKey(item), item]));
  for (const item of problems) for (const number of item.aliases ?? []) byKey.set(String(number),item);
  const verified = [...byId.values()].filter(({proof}) => proof?.complete && proof.outcome >= 0 &&
    Object.values(proof.moves).some(value => value < proof.outcome));
  // Build only the main lines for play. Avoid retaining the larger tree,
  // terminal diagrams, and per-position arrays on a mobile device.
  let mainIndex: Map<string,string> | undefined;
  function uniqueMain(id:string) {
    if (!mainIndex) {
      mainIndex = new Map();
      for (const study of pack.studies) {
        let {setup,turn} = study;
        for (let i=0; i<study.main.length; i+=4) {
          const key = positionKey(setup,turn);
          const move = study.main.slice(i,i+4);
          const previous = mainIndex.get(key);
          mainIndex.set(key, previous === undefined || previous === move ? move : '');
          setup = afterMove(setup,move);
          turn = opposite(turn);
        }
      }
    }
    return mainIndex.get(id); // An empty string means conflicting continuations.
  }
  return {name:pack.name, byId, byKey, byNumber, problems, verified, uniqueMain, maxPieces};
}

export type EndgameLibrary = ReturnType<typeof createLibrary>;
export type History = readonly {before:number[][]; turn:PieceColor; move:{from:GridPoint;to:GridPoint}}[];
export interface Advice {
  key: number;
  code: string;
  /** Exact for the supplied board, player and reversible history. */
  outcome?: Outcome;
  /** Defined only for a tablebase hit. Null when there is no distance proof. */
  distance?: number | null;
  /** Number of positions examined for a history-dependent proof. */
  proofNodes?: number;
}
export type EndgameLookup = (board:number[][], turn:PieceColor, history:History, banned:number[])=>Advice | undefined;

/** Both transformations are involutions. A vertical reflection also exchanges
 * armies and the player to move, preserving the first player's outcome. */
export function orient(setup:string, turn:PieceColor, mirror:boolean, swap:boolean) {
  let ranks = setup.split('/');
  if (mirror) ranks = ranks.map(row=>Array.from(row).reverse().join(''));
  if (swap) ranks = ranks.reverse().map(row=>row.replace(/[1-9a-e]/g,p=>'089abcde1234567'[parseInt(p,16)]));
  return {id:positionKey(ranks.join('/'),swap ? opposite(turn) : turn),
    move:(code:string)=>`${mirror?8-Number(code[0]):code[0]}${swap?9-Number(code[1]):code[1]}` +
      `${mirror?8-Number(code[2]):code[2]}${swap?9-Number(code[3]):code[3]}`};
}

/** A fresh diagram has exactly the rule context used by the offline solver.
 * With any reversible history, books can only suggest root move ordering. */
export function lookupEndgame(library:EndgameLibrary, board:number[][], turn:PieceColor, history:History, banned:number[]): Advice | undefined {
  if (banned.length || board.flat().filter(Boolean).length > library.maxPieces) return;
  const setup = board.map(row => row.map(n => n.toString(16)).join('')).join('/');
  const versions = [orient(setup,turn,false,false), orient(setup,turn,true,false),
    orient(setup,turn,false,true), orient(setup,turn,true,true)];
  const last = history.at(-1);
  const fresh = !last || !!last.before[last.move.to.row][last.move.to.col];
  function advice(code:string, outcome?:Outcome) {
    if (!cloudMoveAllowed(board,turn,history,banned,code)) return;
    return {code,key:moveKey(+code[0],+code[1],+code[2],+code[3]),outcome};
  }
  let suggestion:string | undefined;
  if (fresh) for (const version of versions) {
    const proof = library.byId.get(version.id)?.proof;
    if (!proof || proof.moves[proof.best]!==proof.outcome) continue;
    const code = version.move(proof.best);
    if (proof.complete) return advice(code,proof.outcome);
    suggestion ??= code;
  }
  if (suggestion) return advice(suggestion);
  for (const version of versions) {
    const candidate = library.uniqueMain(version.id);
    if (candidate === undefined) continue;
    if (!candidate) return;
    const code = version.move(candidate);
    if (suggestion && suggestion!==code) return;
    suggestion = code;
  }
  if (suggestion) return advice(suggestion);
}
