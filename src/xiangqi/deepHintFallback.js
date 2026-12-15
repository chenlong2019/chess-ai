import { checkCycleScore, forcedWinDistance, inspectHintPosition, MATE_SCORE, positionHash,
    QUIESCENCE_MAX_PLY, SEARCH_DEPTH_LIMIT, updateZobristMake } from './engine/chess-ai.js'
import { CHECK_LOOP_COST, NON_CAPTURE_LIMIT, RESUMED_CHECK_COST, checkingHistory, moveKey, repetitionOffenderSteps } from './engine/repetition.js'

export const JS_HINT_MAX_DEPTH = SEARCH_DEPTH_LIMIT
const INF = MATE_SCORE + 1000
const CACHE_SIZE = 2048
const SLICE_MS = 6
const side = red => red ? 'red' : 'black'
const key = m => moveKey(m.fx, m.fy, m.tx, m.ty)

function rootState(board, red) {
    return { board, red, hash: positionHash(board, red), trail: [], hasDuplicate: false, draw: false }
}

function childState(state, move, checked) {
    const { fx, fy, tx, ty, piece, capture } = move
    const board = state.board.slice()
    board[fy] = board[fy].slice()
    if (fy !== ty) board[ty] = board[ty].slice()
    board[fy][fx] = 0
    board[ty][tx] = piece
    const trail = capture ? [] : [...state.trail, { board: state.board, red: state.red, hash: state.hash, move, checked }]
    return { board, red: !state.red, hash: updateZobristMake(state.hash, fx, fy, tx, ty, piece, capture),
        trail, hasDuplicate: !capture && (state.hasDuplicate || state.trail.some(p => p.hash === state.hash)),
        draw: false }
}

// Piece identities are needed only when a third occurrence actually arises.
function* adjudicate(state) {
    if (!state.hasDuplicate) return true
    let matches = 0
    for (let i = state.trail.length - 2; i >= 0; i -= 2) {
        const prior = state.trail[i]
        if (prior.hash !== state.hash || ++matches < 2) continue
        let pieces = prior.board.flatMap((row, y) => row.flatMap((p, x) => p
            ? [{ id: y * 9 + x, color: side(p < 8), at: { row: y, col: x } }] : []))
        const cycle = []
        for (let j = i; j < state.trail.length; j++) {
            yield
            const step = state.trail[j]
            const { fx, fy, tx, ty } = step.move
            const move = { from: { row: fy, col: fx }, to: { row: ty, col: tx } }
            cycle.push({ before: step.board, after: state.trail[j+1]?.board ?? state.board,
                pieces, turn: side(step.red), move })
            pieces = pieces.map(p => p.at.row === fy && p.at.col === fx ? { ...p, at: move.to } : p)
        }
        const offender = yield* repetitionOffenderSteps(cycle)
        state.draw = !offender
        return !offender || offender.side === side(state.red)
    }
    return true
}

function* restore(input) {
    const rev = input.reversible
    if (!rev) return rootState(input.board.map(row => row.slice()), input.red)
    if (!/^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/.test(rev.origin) ||
        !['red', 'black'].includes(rev.first) || rev.moves.length > NON_CAPTURE_LIMIT) throw Error('Invalid hint history')
    let state = rootState(rev.origin.split('/').map(row => Array.from(row, p => parseInt(p, 16))), rev.first === 'red')
    for (const code of rev.moves) {
        yield
        if (!/^[0-8][0-9][0-8][0-9]$/.test(code)) throw Error('Invalid hint history move')
        const [fx, fy, tx, ty] = Array.from(code, Number)
        const { moves, checked } = inspectHintPosition(state.board, state.red)
        const move = moves.find(m => m.fx === fx &&
            m.fy === fy && m.tx === tx && m.ty === ty && !m.capture)
        if (!move) throw Error('Illegal move in reversible hint history')
        state = childState(state, move, checked)
    }
    if (state.red !== input.red || !input.board.every((row,y) => row.every((p,x) => p === state.board[y][x])))
        throw Error('Hint history does not reach requested position')
    return state
}

function inspect(state, cache) {
    const slot = Number(state.hash & BigInt(CACHE_SIZE - 1))
    if (cache[slot]?.hash !== state.hash)
        cache[slot] = { ...inspectHintPosition(state.board, state.red), hash: state.hash, preferred: null }
    return cache[slot]
}

// The cache stores geometry, static evaluations and ordering only. A score
// from a different reversible path could have different repetition rights.
function* searchNode(state, depth, ply, alpha, beta, context) {
    yield
    const node = inspect(state, context.cache)
    let moves = node.moves
    if (ply === 0 && context.banned.size) moves = moves.filter(m => !context.banned.has(key(m)))
    if (!moves.length) return -MATE_SCORE + ply
    let repeatedChildren
    if (state.hasDuplicate) {
        repeatedChildren = new Map()
        const allowed = []
        for (const move of moves) {
            if (!move.capture) {
                const child = childState(state, move, node.checked)
                if (!(yield* adjudicate(child))) continue
                repeatedChildren.set(move, child)
            }
            allowed.push(move)
        }
        moves = allowed
        if (!moves.length) return -MATE_SCORE + ply
    }
    if (state.draw || !node.attackers || state.trail.length >= NON_CAPTURE_LIMIT) return 0
    if (ply === 0 && moves.length < 2) context.checks = null
    const quiet = depth <= 0
    if (depth === -QUIESCENCE_MAX_PLY) return node.score
    let best = -INF
    if (quiet && !node.checked) {
        best = node.score
        if (best >= beta) return best
        alpha = Math.max(alpha, best)
        moves = moves.filter(m => m.capture)
    }
    const preferred = ply === 0 ? context.previous : node.preferred
    if (preferred) {
        const index = moves.findIndex(m => key(m) === preferred)
        if (index > 0) moves = [moves[index], ...moves.slice(0, index), ...moves.slice(index+1)]
    }
    let bestMove = null
    for (const move of moves) {
        const child = repeatedChildren?.get(move) ?? childState(state, move, node.checked)
        const cost = ply === 0 ? 48 * Math.min(3, context.visits.get(child.hash) ?? 0) : 0
        const resumed = ply === 0 && context.checks?.resumed && context.checks.check === key(move)
        const trail = child.trail
        const restored = context.checks && node.checked && trail.length >= 4 && trail.length < NON_CAPTURE_LIMIT-2 &&
            trail.at(-4).hash === child.hash && !trail.at(-4).checked && trail.at(-3).checked && !trail.at(-2).checked
        const window = restored ? Math.min(INF, -alpha + CHECK_LOOP_COST) : -alpha
        let score = -(yield* searchNode(child, depth-1, ply+1, -beta, cost ? INF : window, context))
        if (restored) score = -checkCycleScore(-score, CHECK_LOOP_COST)
        if (resumed) score = checkCycleScore(score, RESUMED_CHECK_COST)
        if (cost && score && forcedWinDistance(score) === null) score -= cost
        if (score > best) {
            best = score
            bestMove = move
        }
        alpha = Math.max(alpha, best)
        if (alpha >= beta) break
    }
    if (bestMove) {
        node.preferred = key(bestMove)
        if (ply === 0) context.best = bestMove
    }
    return best
}

function* iterations(input, publish) {
    const root = yield* restore(input)
    if (!(yield* adjudicate(root))) return null
    const visits = new Map()
    if (!input.reversible) for (const hash of input.history ?? []) visits.set(hash, (visits.get(hash) ?? 0) + 1)
    const checks = checkingHistory(root.board, root.red, input.reversible)
    const context = { cache: Array(CACHE_SIZE), banned: new Set(input.banned), visits, checks,
        previous: input.blindTest ? undefined : input.endgameHint, best: null }
    let result = null
    for (let depth = 1; depth <= JS_HINT_MAX_DEPTH; depth++) {
        context.best = null
        const score = yield* searchNode(root, depth, 0, -INF, INF, context)
        if (!context.best) return null
        const { fx, fy, tx, ty } = context.best
        result = { fx, fy, tx, ty, score: score || 0, depth, proven: forcedWinDistance(score) !== null }
        publish(result)
        if (result.proven || depth === JS_HINT_MAX_DEPTH) return result
        context.previous = key(context.best)
        yield
    }
    return result
}

/** Search every allowed root move in each iteration, cooperatively on a single JS thread. */
export async function searchDeepHint(input, signal, onUpdate, timeLimit = Infinity) {
    const deadline = performance.now() + timeLimit
    let completed = null
    function checkAbort() {
        if (signal?.aborted) {
            const error = Error('Hint search cancelled')
            error.name = 'AbortError'
            throw error
        }
    }
    checkAbort()
    // A caller may request a hint from an ordinary search's onIteration callback.
    // Let that synchronous search finish using the engine's scratch state first.
    await new Promise(resolve => setTimeout(resolve, 0))
    const search = iterations(input, result => { checkAbort(); completed = result; onUpdate?.(result) })
    for (;;) {
        checkAbort()
        const now = performance.now()
        if (now >= deadline) return completed
        const until = Math.min(deadline, now + SLICE_MS)
        let count = 0
        do {
            const step = search.next()
            checkAbort()
            if (step.done) return step.value
        } while (++count < 256 && performance.now() < until)
        await new Promise(resolve => setTimeout(resolve, 0))
    }
}
