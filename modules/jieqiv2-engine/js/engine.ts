import {
  FILES, SQUARES, afterLegalMove, createGame, createOpenGame, createPublicGame, endGame, initialRoles, NO_CAPTURE_LIMIT,
  legalTargets, opposite, playMove, restoreGame, saveGame, undoMove,
  type Game, type Kind, type Piece, type PublicGame, type Role, type RulePosition, type Side,
} from '../../jieqi-engine/rules.ts';
import { kinds, material } from '../../jieqi-engine/ai/probability.ts';
import { orderedMoves, type Choice } from '../../jieqi-engine/ai/moveOrder.ts';
import { evaluator, revealValue, value } from '../../jieqi-engine/ai/evaluation.ts';

export { createGame, createOpenGame, createPublicGame, endGame, legalTargets, playMove, restoreGame, saveGame, undoMove };
export const DEFAULT_TIME_MS = 1000;
export const VERSION = '1.0.1';
const starts = [0, 1, 2, 3, 5, 6, 7, 8, 19, 25, 27, 29, 31, 33, 35, 4];
const slots = [...starts, ...starts.map(at => (9 - Math.floor(at / FILES)) * FILES + at % FILES)];
const side = (id: number): Side => id < 16 ? 'black' : 'red';
const names = [...kinds, 'king'] as const;
const reasons = ['playing', 'missingKing', 'mate', 'stalemate', 'perpetual', 'repetition', 'bareKings', 'noCapture', 'resign', 'agreement'];
type Event = Choice & { mover: number; captured: number; revealed: boolean; capturedHidden: boolean; check: boolean; side: Side };
export type Observation = Omit<RulePosition, 'moves'> & {
  readonly viewer: Side;
  readonly check: boolean;
  readonly ids: readonly number[];
  readonly faces: readonly (Kind | null)[];
  readonly moves: readonly Event[];
};

/** 仅在裁判边界调用。复制允许的字段，不读取 deal、before 或对手私有的暗吃身份。 */
export function observe(game: PublicGame, viewer = game.turn): Observation {
  const ids = Array<number>(SQUARES).fill(-1);
  slots.forEach((at, id) => { ids[at] = id; });
  const faces = Array<Kind | null>(32).fill(null);
  const moves = game.moves.map(m => {
    const mover = ids[m.from], captured = ids[m.to];
    if (side(mover) !== m.side || mover < 0 || (captured >= 0) !== !!m.captured) throw Error('无效的揭棋历史');
    ids[m.to] = mover;
    ids[m.from] = -1;
    if (m.captured && (!m.captured.wasHidden || viewer === m.side || game.result)) {
      const kind = m.captured.kind;
      if (kind === 'hidden') throw Error('当前视角缺少可见的吃子记录');
      faces[captured] = kind;
    }
    return { from: m.from, to: m.to, mover, captured, revealed: !!m.revealed,
      capturedHidden: !!m.captured?.wasHidden, check: m.check, side: m.side };
  });
  const board = game.board.map((p, at): Piece | null => {
    const id = ids[at];
    if (!!p !== (id >= 0) || (p && p.side !== side(id))) throw Error('棋谱与棋面不符');
    if (!p) return null;
    if (p.hidden) {
      if (slots[id] !== at || initialRoles[id % 16] !== p.origin) throw Error('暗子位置无效');
      return { side: p.side, hidden: true, origin: p.origin };
    }
    faces[id] = p.kind;
    return { side: p.side, hidden: false, kind: p.kind };
  });
  const result = game.result ? { winner: game.result.winner, reason: game.result.reason } as Game['result'] : null;
  return { board, viewer, turn: game.turn, quietPlies: game.quietPlies, moves, keys: [...game.keys],
    check: game.check, faces, ids, result };
}

// Validate at the API boundary only. Simulations are built by afterLegalMove.
// Reconstruct from public faces and the move log, never from a game deal.
function validate(o: Observation) {
  const fail = () => { throw Error('揭棋观察与公开历史不符'); };
  if (o.ids.length !== SQUARES || o.board.length !== SQUARES || o.faces.length !== 32 ||
      !['red', 'black'].includes(o.viewer) || o.moves.length > 31 * NO_CAPTURE_LIMIT) fail();
  const open = o.faces.every(Boolean) && !o.moves.some(m => m.revealed || m.capturedHidden);
  const initial = open ? restoreGame(JSON.stringify({
    open: true, deal: [...o.faces.slice(0, 15), ...o.faces.slice(16, 31)], moves: [],
  })) : createPublicGame();
  if (!initial) return fail();
  let state: RulePosition & { check: boolean } = initial;
  const moves: Event[] = [];
  const ids = Array<number>(SQUARES).fill(-1);
  slots.forEach((at, id) => { ids[at] = id; });
  for (const m of o.moves) {
    const { from, to, mover, captured } = m;
    if (mover !== ids[from] || captured !== ids[to] || m.side !== state.turn ||
        !legalTargets(state, from).includes(to) || m.revealed !== !!state.board[from]?.hidden ||
        m.capturedHidden !== !!state.board[to]?.hidden) fail();
    if (m.capturedHidden && (o.faces[captured] !== null) !== (m.side === o.viewer || !!o.result)) fail();
    if (captured >= 0 && !m.capturedHidden) {
      const p = state.board[to];
      if (!p || p.hidden || p.kind !== o.faces[captured]) fail();
    }
    const face = o.faces[mover];
    if (!face || (m.revealed && face === 'king')) return fail();
    const next = afterLegalMove(state, from, to, m.revealed ? face as Role : null);
    if (m.check !== next.check) fail();
    ids[to] = mover;
    ids[from] = -1;
    moves.push(m);
    state = { ...next, moves };
  }
  for (let at = 0; at < SQUARES; ++at) {
    const p = state.board[at], q = o.board[at], id = ids[at];
    if (id !== o.ids[at] || !!p !== !!q) fail();
    if (!p || !q) continue;
    if (p.side !== q.side || p.hidden !== q.hidden || (p.hidden ? !q.hidden || p.origin !== q.origin : q.hidden || p.kind !== q.kind)
        || o.faces[id] !== (p.hidden ? null : p.kind)) fail();
  }
  const end = o.result?.reason;
  if (end === 'agreement' || end === 'resign') {
    if (state.result || o.result?.winner !== (end === 'agreement' ? null : opposite(state.turn))) fail();
  } else if (state.result?.reason !== end || state.result?.winner !== o.result?.winner) fail();
  if (o.turn !== state.turn || o.check !== state.check || o.quietPlies !== state.quietPlies ||
      o.keys.length !== state.keys.length || state.keys.some((key, i) => key !== o.keys[i])) fail();
  // Known captures and live pieces together cannot exceed either inventory.
  return { red: pool(o, 'red'), black: pool(o, 'black') };
}

/** JQ2 单行协议完全独立于 JQ1。第 i 枚棋子的编号固定为起始格编号。 */
export function nativeInput(o: Observation) {
  validate(o);
  return encode(o);
}
function encode(o: Observation) {
  const fields: (number | string)[] = ['JQ2', 15, NO_CAPTURE_LIMIT, Number(o.viewer === 'red'), Number(o.turn === 'red'),
    o.quietPlies, o.result ? reasons.indexOf(o.result.reason) : 0,
    o.result?.winner ? Number(o.result.winner === 'red') : -1, Number(o.check)];
  for (const [i, face] of o.faces.entries()) fields.push(o.ids.indexOf(i), face === null ? -1 : names.indexOf(face));
  fields.push(o.moves.length);
  for (const m of o.moves) fields.push(m.from, m.to, m.mover, m.captured, Number(m.revealed), Number(m.capturedHidden), Number(m.check));
  return fields.join(' ') + '\n';
}

type Pool = { bag: Role[]; ids: number[]; mean: number };
function pool(o: Observation, color: Side): Pool {
  const bag = initialRoles.slice();
  const ids: number[] = [];
  for (let j = 0; j < 15; ++j) {
    const id = (color === 'red' ? 16 : 0) + j, face = o.faces[id];
    if (face === null) ids.push(id);
    else {
      const at = face === 'king' ? -1 : bag.indexOf(face);
      if (at < 0) throw Error('揭棋库存冲突');
      bag.splice(at, 1);
    }
  }
  return { bag, ids, mean: bag.reduce((sum, k) => sum + material[k], 0) / Math.max(1, ids.length) };
}
export function belief(o: Observation) { return validate(o); }

// Portable JavaScript reference policy for the normal, unrestricted inventory.
// Only the simulated transition sees a sampled face. Both players get their own view.
type Stats = Choice & { visits: number; sum: number; provenWin: boolean };
type Node = { visits: number; actions: Stats[] };
export type Options = { timeMs?: number; iterations?: number; seed?: number; cancelled?: () => boolean };
function* search(o: Observation, options: Options) {
  const start = performance.now();
  const limit = options.iterations ?? 0, ms = options.timeMs ?? (limit ? 0 : DEFAULT_TIME_MS);
  let seed = options.seed ?? 17;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 10_000_000 || !Number.isFinite(ms) || ms < 0 || ms > 60000 ||
    !Number.isSafeInteger(seed) || o.turn !== o.viewer) throw Error('无效的搜索参数或视角');
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const pools = belief(o);
  const sample = () => {
    const world = [...o.faces];
    for (const { bag, ids } of [pools.red, pools.black]) {
      const remaining = [...bag];
      for (const id of ids) world[id] = remaining.splice(Math.floor(random() * remaining.length), 1)[0];
    }
    return world as Kind[];
  };
  const tree = new Map<string, Node>();
  function node(view: Observation) {
    const key = encode(view);
    const known = tree.get(key);
    if (known) return { n: known, fresh: false };
    const choices = orderedMoves(view, pool(view, opposite(view.turn)).mean);
    const n = { visits: 0, actions: choices.map(a => ({ from: a.from, to: a.to, visits: 0, sum: 0, provenWin: false })) };
    if (tree.size < 4096) tree.set(key, n);
    return { n, fresh: true };
  }
  function select(n: Node): Stats {
    if (n.visits < n.actions.length) return n.actions[n.visits];
    const u = 0.30 * Math.sqrt(Math.log(n.visits));
    const score = (a: Stats) => a.provenWin ? Infinity : a.sum / a.visits + u / Math.sqrt(a.visits);
    return n.actions.reduce((a, b) => score(a) >= score(b) ? a : b);
  }
  const evals = { red: [evaluator('red', false), evaluator('red', true)], black: [evaluator('black', false), evaluator('black', true)] };
  function utility(view: Observation) {
    if (view.result) return !view.result.winner ? 0 : view.result.winner === view.viewer ? 1 : -1;
    const open = !view.board.some(p => p?.hidden);
    const f = evals[view.viewer][Number(open)](view, 0);
    const score = value(f, pool(view, view.viewer).mean, pool(view, opposite(view.viewer)).mean);
    return Math.tanh((open ? score : revealValue(score)) / 950);
  }
  const root = node(o).n;
  let depth = 0;
  const stop = () => options.cancelled?.() || ((ms > 0 || !limit) && performance.now() - start >= ms);
  while (root.actions.length && (!limit || root.visits < limit) && !stop()) {
    const world = sample();
    const faces = [...o.faces];
    for (const m of o.moves) if (m.capturedHidden) faces[m.captured] = null;
    const ids = [...o.ids];
    let state: RulePosition & { check: boolean; moves: Event[] } = {
      board: o.board, check: o.check, keys: o.keys, quietPlies: o.quietPlies, turn: o.turn, result: o.result, moves: [...o.moves],
    };
    function view(viewer: Side): Observation {
      const visible = [...faces];
      for (const m of state.moves) if (m.capturedHidden && (m.side === viewer || state.result)) visible[m.captured] = world[m.captured];
      return { ...state, viewer, ids, faces: visible };
    }
    const path: [Node, Stats, Side][] = [];
    let n = root;
    while (n.actions.length && path.length < 16) {
      const action = select(n), { from, to } = action;
      const mover = ids[from], captured = ids[to], actor = state.turn;
      const revealed = !!state.board[from]?.hidden, capturedHidden = !!state.board[to]?.hidden;
      path.push([n, action, actor]);
      const next = afterLegalMove(state, from, to, revealed ? world[mover] as Role : null);
      ids[to] = mover;
      ids[from] = -1;
      faces[mover] = world[mover];
      state = { ...next, moves: [...state.moves, { from, to, mover, captured, revealed, capturedHidden, check: next.check, side: actor }] };
      if (next.result) {
        if (!revealed && next.result.winner === actor) action.provenWin = true;
        break;
      }
      const child = node(view(next.turn));
      if (child.fresh) break;
      n = child.n;
    }
    const score = { red: utility(view('red')), black: utility(view('black')) };
    depth = Math.max(depth, path.length);
    for (const [parent, edge, actor] of path) {
      parent.visits++;
      edge.visits++;
      edge.sum += score[actor];
    }
    // Only yield at a complete simulation boundary. No tree or RNG reset on resume.
    yield;
  }
  const candidates = root.actions.map(({ from, to, visits, sum, provenWin }) => ({ from, to, visits, mean: visits ? sum / visits : 0, provenWin }))
    .sort((a, b) => Number(b.provenWin) - Number(a.provenWin) || b.visits - a.visits || b.mean - a.mean);
  const first = candidates[0];
  return { engine: 'jieqiv2-js' as const, profile: 'jq2-js' as const, version: VERSION, best: first ? { from: first.from, to: first.to } : null,
    simulations: root.visits, nodes: tree.size, depth, candidates, elapsedMs: performance.now() - start };
}

/** Worker/CLI entry point. */
export function analyze(o: Observation, options: Options = {}) {
  const steps = search(o, options);
  let item = steps.next();
  while (!item.done) item = steps.next();
  return item.value;
}

/** Cooperative mobile entry point. Sleep time counts towards the same move budget. */
export async function think(o: Observation, options: Options = {}) {
  const steps = search(o, options);
  while (!options.cancelled?.()) {
    const slice = performance.now() + 6;
    do {
      const item = steps.next();
      if (item.done) return options.cancelled?.() ? null : item.value;
    } while (performance.now() < slice);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return null;
}
