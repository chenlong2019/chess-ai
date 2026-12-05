const PIECE_VALUE = Object.freeze([
    0,
    900,
    400,
    200,
    150,
    100000,
    450,
    100,
    900,
    400,
    200,
    150,
    100000,
    450,
    100,
])
const chessDefault = {
    1: '車',
    2: '马',
    3: '相',
    4: '仕',
    5: '帅',
    6: '炮',
    7: '兵',
    8: '車',
    9: '马',
    10: '象',
    11: '士',
    12: '将',
    13: '炮',
    14: '卒',
}
export function inBoard(x, y) {
    return x >= 0 && x < 9 && y >= 0 && y < 10
}
export function getVal(piece) {
    return PIECE_VALUE[piece] || 0
}

export function moveToString(fx, fy, tx, ty, piece) {
    const id = piece
    const chessName = chessDefault[piece]
    let fh = fx,
        fv = 9 - fy,
        th = tx,
        tv = 9 - ty
    let startX = fh
    let endX = th
    let north = '进'
    if (id < 8) {
        startX = fh + 1
        endX = th + 1
    } else {
        startX = 9 - fh
        endX = 9 - th
    }
    if (fv === tv) {
        return `${chessName}${startX}平${endX}`
    }
    if (fv > tv) {
        north = '退'

        if (id >= 8) {
            north = '进'
        } else {
        }
    }
    if (fv < tv) {
        north = '进'

        if (id >= 8) {
            north = '退'
        } else {
        }
    }
    if (th === fh) {
        return `${chessName}${startX}${north}${Math.abs(fv - tv)}`
    } else {
        return `${chessName}${startX}${north}${endX}`
    }
}

export function addToMoves(board, piece, pieceColor, fx, fy, tx, ty, visitor, moveMoves) {
    if (tx < 0 || tx > 8 || ty < 0 || ty > 9) {
        return
    }
    const capture = board[ty][tx]
    const targetColor = board[ty][tx] < 8
    if (capture === 0) {
        if (visitor) {
            visitor.visitEmpty(pieceColor, [fx, fy], [tx, ty], piece)
        }
        if (moveMoves) {
            moveMoves.push({ fx, fy, tx, ty, piece, capture })
        }
        return
    }

    if (pieceColor !== targetColor) {
        if (visitor) {
            visitor.visitCapture(pieceColor, [fx, fy], [tx, ty], piece, capture)
        }
        if (moveMoves) {
            moveMoves.push({ fx, fy, tx, ty, piece, capture })
        }

    } else {
        if (visitor) {
            visitor.visitBlock(pieceColor, [fx, fy], [tx, ty], piece, capture)
        }
        // if (moveMoves) {
        //     moveMoves.push({ fx, fy, tx, ty, piece, capture })
        // }

    }
}
