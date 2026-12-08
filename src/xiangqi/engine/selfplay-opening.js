import { canMove } from './ChessPieceRule.js'
import { INITIAL_RED_BOTTOM_BOARD } from './chess-ai.js'
import { moveKey } from './repetition.js'
import { selfplayOpenings } from './selfplay-openings.js'

const lines = new Map(selfplayOpenings.map(({ moves }) => [moves.join(' '), moves]))

export function knownSelfplayOpening(key) {
    return lines.has(key)
}

function openingFamily(first) {
    const mirror = `${8 - Number(first[0])}${first[1]}${8 - Number(first[2])}${first[3]}`
    return first < mirror ? first : mirror
}

/** @param {string | undefined} [previousFirst] */
export function chooseSelfplayOpening(previousFirst, random = Math.random) {
    const keys = [...lines.keys()]
    const previousFamily = previousFirst && openingFamily(previousFirst)
    const alternatives = keys.filter(key => openingFamily(key.slice(0, 4)) !== previousFamily)
    const choices = alternatives.length ? alternatives : keys
    return choices[Math.floor(random() * choices.length)]
}

export function openingMoveCode({ from, to }, first) {
    const red = first === 'red'
    return `${from.col}${red ? from.row : 9 - from.row}${to.col}${red ? to.row : 9 - to.row}`
}

// The saved key identifies a validated line. Replay its short prefix against the
// standard position so a changed turn, edited setup or different move leaves book.
export function selfplayOpeningMove(key, history, board, turn, bans) {
    const moves = lines.get(key)
    if (!moves || history.length >= moves.length) return null
    const first = history[0]?.turn ?? turn
    let expectedTurn = first
    const expected = INITIAL_RED_BOTTOM_BOARD.map(row => row.slice())
    for (let i = 0; i < history.length; i++) {
        const step = history[i]
        if (step.turn !== expectedTurn || openingMoveCode(step.move, first) !== moves[i]) return null
        const { from, to } = step.move
        expected[to.row][to.col] = expected[from.row][from.col]
        expected[from.row][from.col] = 0
        expectedTurn = expectedTurn === 'red' ? 'black' : 'red'
    }
    if (turn !== expectedTurn || !expected.every((row, y) => row.every((piece, x) => piece === board[y][x]))) return null
    let [fx, fy, tx, ty] = Array.from(moves[history.length], Number)
    if (first === 'black') { fy = 9 - fy; ty = 9 - ty }
    if (!board[fy][fx] || (board[fy][fx] < 8) !== (turn === 'red') ||
        bans.has(moveKey(fx, fy, tx, ty)) || !canMove(board.slice().reverse(), 9 - fy, fx, 9 - ty, tx)) return null
    return { from: { col: fx, row: fy }, to: { col: tx, row: ty } }
}
