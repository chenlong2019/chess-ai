import { NON_CAPTURE_LIMIT as quietLimit, checkingHistory, moveKey, repetitionOffender } from './repetition.js'
import { canMove } from './ChessPieceRule.js'

export function isAttackingPiece(piece) {
    const kind = piece > 7 ? piece - 7 : piece
    return kind === 1 || kind === 2 || kind === 6 || kind === 7
}

function reversibleStart(turn, history) {
    let start = history.length
    while (start > 0 && history.length - start < quietLimit) {
        const step = history[start - 1]
        if (step.turn === turn || step.before[step.move.to.row][step.move.to.col]) break
        turn = step.turn
        --start
    }
    return start
}

// The C++ engine replays the same suffix, including its true starting side.
export function reversibleHistory(board, turn, history) {
    const suffix = history.slice(reversibleStart(turn, history))
    return {
        origin: (suffix[0]?.before ?? board).map(row => row.map(n => n.toString(16)).join('')).join('/'),
        first: suffix[0]?.turn ?? turn,
        moves: suffix.map(({ move: { from, to } }) => `${from.col}${from.row}${to.col}${to.row}`),
    }
}

// A remote recommendation knows the diagram, but not the game's repetition history.
export function cloudMoveAllowed(board, turn, history, banned, move) {
    if (banned.length || !/^[0-8][0-9][0-8][0-9]$/.test(move)) return false
    const start = reversibleStart(turn, history)
    if (history.length - start >= quietLimit - 1) return false
    const [fx, fy, tx, ty] = Array.from(move, Number)
    const piece = board[fy][fx], target = board[ty][tx]
    if (!piece || (piece <= 7) !== (turn === 'red') || target === 5 || target === 12 ||
        !canMove(board.slice().reverse(), 9-fy, fx, 9-ty, tx)) return false
    // A returning check needs a local comparison with the alternatives.
    if (!target && history.length - start >= 2 && checkingHistory(board, turn === 'red',
        reversibleHistory(board, turn, history))?.check === moveKey(fx, fy, tx, ty)) return false
    const after = board.map(row => row.slice())
    after[fy][fx] = 0
    after[ty][tx] = piece
    if (!after.some(row => row.some(isAttackingPiece))) return false
    for (let i = start; i < history.length; i++) {
        const step = history[i]
        const position = step.turn === turn ? board : after
        if (step.before.every((row, y) => row.every((p, x) => p === position[y][x]))) return false
    }
    return true
}

// One ply is one move by either player. Call after checking for a legal move.
export function drawReason(board, turn, history, respectRepetitionResponsibility = true) {
    if (!board.some(row => row.some(isAttackingPiece))) {
        return 'no attacking material'
    }
    const start = reversibleStart(turn, history)
    let occurrences = 1
    for (let i = history.length-1; i >= start; --i) {
        const { before, turn: earlierTurn } = history[i]
        if (earlierTurn === turn && before.every((row,y) => row.every((p,x) => p === board[y][x]))) {
            // A defender's forced reply can be the first move to restore the
            // position a third time. The checking/chasing side still must vary.
            if (++occurrences === 3) {
                if (!respectRepetitionResponsibility || !repetitionOffender(history.slice(i))) return 'threefold'
                break
            }
        }
    }
    return history.length - start >= quietLimit ? '60 non-capture plies' : null
}
