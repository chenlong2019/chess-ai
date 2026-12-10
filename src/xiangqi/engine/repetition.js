import { canMove, isCheck } from './ChessPieceRule.js'

export function moveKey(fx, fy, tx, ty) {
    return (fy * 9 + fx) * 90 + ty * 9 + tx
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
    const seen = new Set(), examined = new Set()
    const opponent = turn === 'red' ? 'black' : 'red'
    let expected = opponent
    for (let i = history.length - 1; i >= 0; i--) {
        const step = history[i]
        if (step.turn !== expected || step.before[step.move.to.row][step.move.to.col]) break
        expected = expected === turn ? opponent : turn
        if (step.turn !== opponent || examined.has(step.hash)) continue
        if (!seen.has(step.hash)) { seen.add(step.hash); continue }
        examined.add(step.hash)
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
