import { createPstTable } from './pst.js'
import { getVal } from './utils.js'
import { pawnWeights } from './pawn-weights.js'

const pst = createPstTable()

// Material and placement depend only on the piece and square.
export const squareValues = Array.from({ length: 15 }, (_, piece) =>
    Array.from({ length: 10 }, (_, y) =>
        Array.from({ length: 9 }, (_, x) => {
            if (!piece) return 0
            const red = piece < 8
            const kind = red ? piece : piece - 7
            const rank = red ? y : 9 - y
            // Before crossing, a pawn has only one forward destination.
            const pawnDiscount = kind === 7 && rank >= 5 ? (rank === 5 ? pawnWeights.river : pawnWeights.home) : 0
            return getVal(piece) + pst[kind][rank][x] - pawnDiscount
        })
    )
)
