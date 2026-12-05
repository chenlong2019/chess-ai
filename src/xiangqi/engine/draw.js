// One ply is one move by either player. Call after checking for a legal move.
export function drawReason(board, turn, history) {
    if (!board.some(row => row.some(piece => piece && [1,2,6,7].includes((piece-1)%7+1)))) {
        return 'no attacking material'
    }
    let occurrences = 1
    let quiet = 0
    for (let i = history.length-1; i >= 0; --i) {
        const { before, turn: earlierTurn, move: { to } } = history[i]
        if (before[to.row][to.col]) break
        ++quiet
        if (earlierTurn === turn && before.every((row,y) => row.every((p,x) => p === board[y][x]))) {
            if (++occurrences === 3) return 'threefold'
        }
        if (quiet === 60) return '60 non-capture plies'
    }
    return null
}
