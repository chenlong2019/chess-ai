import { repetitionOffender } from './repetition.js'

const quietLimit = 60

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
