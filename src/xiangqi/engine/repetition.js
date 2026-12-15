import { canMove, isCheck } from './ChessPieceRule.js'

export function moveKey(fx, fy, tx, ty) {
    return (fy * 9 + fx) * 90 + ty * 9 + tx
}

export const CHECK_LOOP_COST = 36
export const RESUMED_CHECK_COST = 24
export const NON_CAPTURE_LIMIT = 60

function quietStep(board, [x, y, u, v], red, check) {
    const rules = board.slice().reverse()
    if (!board[y][x] || (board[y][x] < 8) !== red || board[v][u] || !canMove(rules, 9-y, x, 9-v, u)) return false
    board[v][u] = board[y][x]
    board[y][x] = 0
    return isCheck(rules, !red) === check
}

// The suffix contains only non-captures. Undo the last two moves on a copy,
// keeping the actual check and evasion separate from a one-turn pause.
export function checkingHistory(board, red, reversible) {
    const moves = reversible?.moves
    if (!Array.isArray(moves) || moves.length < 2 || moves.length >= NON_CAPTURE_LIMIT-2 ||
        isCheck(board.slice().reverse(), red)) return null
    const tail = moves.slice(-6)
    if (tail.some(code => typeof code !== 'string' || !/^[0-8][0-9][0-8][0-9]$/.test(code))) return null
    const earlier = board.map(row => row.slice())
    function undo(code, mover) {
        const [x, y, u, v] = Array.from(code, Number)
        if (earlier[y][x] || !earlier[v][u] || (earlier[v][u] < 8) !== mover) return null
        earlier[y][x] = earlier[v][u]
        earlier[v][u] = 0
        return [u, v, x, y]
    }
    const reply = undo(tail.at(-1), !red)
    if (!reply) return null
    const wasCheck = isCheck(earlier.slice().reverse(), !red)
    const back = undo(tail.at(-2), red)
    if (!back || isCheck(earlier.slice().reverse(), red)) return null
    const trial = board.map(row => row.slice())
    if (wasCheck) {
        if (!quietStep(trial, back, red, true) || !quietStep(trial, reply, !red, false)) return null
        return { check: moveKey(...back), resumed: false, beforeCheck: earlier }
    }
    if (moves.length < 6 || moves.length >= NON_CAPTURE_LIMIT-4) return null

    // Replaying both ways catches a blocked escape or a new countercheck
    // after the pause. A repeated coordinate alone says nothing about either.
    const cycle = tail.slice(0, 4).map(code => Array.from(code, Number))
    for (const [i, move] of cycle.entries()) {
        const [x, y] = move
        const mover = i % 2 ? !red : red
        if (trial[y][x] !== earlier[y][x] || !quietStep(earlier, move, mover, mover === red) ||
            !quietStep(trial, move, mover, mover === red)) return null
    }
    if (!board.every((row, y) => row.every((p, x) => p === trial[y][x]))) return null
    return { check: moveKey(...cycle[0]), resumed: true }
}

// Return the single non-capturing move that could restore this earlier position.
function restoringMove(board, earlier, red) {
    let from, to
    for (let y = 0; y < 10; y++) for (let x = 0; x < 9; x++) {
        const a = board[y][x], b = earlier[y][x]
        if (a === b) continue
        if (a && !b && !from && (a < 8) === red) from = { col: x, row: y }
        else if (!a && b && !to) to = { col: x, row: y }
        else return null
    }
    if (!from || !to || board[from.row][from.col] !== earlier[to.row][to.col]) return null
    return canMove(board.slice().reverse(), 9-from.row, from.col, 9-to.row, to.col) ? { from, to } : null
}

function threatens(board, attacker, victim) {
    const { row: y, col: x } = attacker
    const { row: ty, col: tx } = victim
    const kind = (board[y][x] - 1) % 7 + 1
    const target = (board[ty][tx] - 1) % 7 + 1
    if (kind === 5 || kind === 7 || target === 5) return false
    if (target === 7 && (board[ty][tx] < 8 ? ty >= 5 : ty <= 4)) return false
    const rules = board.slice().reverse()
    if (!canMove(rules, 9-y, x, 9-ty, tx)) return false
    if (kind === target && canMove(rules, 9-ty, tx, 9-y, x)) return false
    if ((kind === 2 || kind === 6) && target === 1) return true
    const after = rules.map(row => row.slice())
    after[9-ty][tx] = after[9-y][x]
    after[9-y][x] = 0
    for (let r = 0; r < 10; r++) for (let c = 0; c < 9; c++) {
        if (after[r][c] && (after[r][c] < 8) !== (board[y][x] < 8) &&
            canMove(after, r, c, 9-ty, tx)) return false
    }
    return true
}

function* pressure(steps, side) {
    let victims
    let checksOnly = true
    for (const step of steps) {
        if (step.turn !== side) continue
        if (isCheck(step.after.slice().reverse(), side === 'black')) continue
        checksOnly = false
        const chased = new Set()
        for (const victim of step.pieces.filter(p => p.color !== side)) {
            if (victims && !victims.has(victim.id)) continue
            yield
            for (const attacker of step.pieces.filter(p => p.color === side)) {
                const moved = attacker.at.row === step.move.from.row && attacker.at.col === step.move.from.col
                const dest = moved ? step.move.to : attacker.at
                if (threatens(step.after, dest, victim.at) && !threatens(step.before, attacker.at, victim.at)) {
                    chased.add(victim.id)
                    break
                }
            }
        }
        if (!chased.size) return 0
        victims = chased
    }
    return checksOnly ? 2 : 1
}

// Compare both players over the same two returns to this position. A check
// takes precedence over a chase; equal responsibility is an ordinary draw.
export function repetitionOffender(cycle) {
    const search = repetitionOffenderSteps(cycle)
    let step
    do { step = search.next() } while (!step.done)
    return step.value
}

// For an exact draw table, equal current responsibility is insufficient.
// Both sides must have actually interrupted their own checks and chases.
export function stoppedPressure(cycle, side) {
    const checks = pressure(cycle, side)
    let step
    do { step = checks.next() } while (!step.done)
    return step.value === 0
}

export function bothStoppedPressure(cycle) {
    return stoppedPressure(cycle, 'red') && stoppedPressure(cycle, 'black')
}

// The asynchronous hint can pause a long-chase adjudication between victims.
export function* repetitionOffenderSteps(cycle) {
    const red = yield* pressure(cycle, 'red')
    const black = yield* pressure(cycle, 'black')
    if (red === black) return null
    return { side: red > black ? 'red' : 'black', reason: Math.max(red, black) === 2 ? '长将' : '长捉' }
}

// Only inspect continuous, reversible play. A third occurrence includes side to move.
export function repetitionBans(history, pieces, board, turn) {
    const bans = new Map()
    if (history.length < 7) return bans
    const seen = new Set()
    const opponent = turn === 'red' ? 'black' : 'red'
    let expected = opponent
    for (let i = history.length - 1; i >= 0; i--) {
        const step = history[i]
        if (step.turn !== expected || step.before[step.move.to.row][step.move.to.col]) break
        expected = expected === turn ? opponent : turn
        if (step.turn !== opponent) continue
        if (!seen.has(step.hash)) { seen.add(step.hash); continue }
        // Only the latest pair of identical diagrams can decide a third
        // occurrence. Two boards that share a hash may still be different.
        let later = 0
        for (let j = i + 2; j < history.length; j += 2) {
            const next = history[j]
            if (step.hash === next.hash && step.before.every((row, y) => row.every((p, x) => p === next.before[y][x])) &&
                ++later > 1) break
        }
        if (later !== 1) continue
        const move = restoringMove(board, step.before, turn === 'red')
        if (!move) continue
        const cycle = [...history.slice(i), { before: board, after: step.before, pieces, turn, move }]
        const offender = repetitionOffender(cycle)
        if (offender?.side === turn) {
            bans.set(moveKey(move.from.col, move.from.row, move.to.col, move.to.row), offender.reason)
        }
    }
    return bans
}
