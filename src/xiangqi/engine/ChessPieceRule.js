
function isRed(id) {
    return id >= 1 && id <= 7;
}
function isBlack(id) {
    return id >= 8 && id <= 14;
}

function getBlockCount(board, r1, c1, r2, c2) {
    let count = 0;
    if (r1 === r2) {
        const minC = Math.min(c1, c2);
        const maxC = Math.max(c1, c2);
        for (let c = minC + 1; c < maxC; c++) {
            if (board[r1][c] !== 0) count++;
        }
    } else if (c1 === c2) {
        const minR = Math.min(r1, r2);
        const maxR = Math.max(r1, r2);
        for (let r = minR + 1; r < maxR; r++) {
            if (board[r][c1] !== 0) count++;
        }
    }
    return count;
}

function isHorseBlock(board, r1, c1, r2, c2) {
    const dr = r2 - r1;
    const dc = c2 - c1;
    if (Math.abs(dr) === 2) {
        const blockR = r1 + dr / 2;
        return board[blockR][c1] !== 0;
    }
    if (Math.abs(dc) === 2) {
        const blockC = c1 + dc / 2;
        return board[r1][blockC] !== 0;
    }
    return true;
}

function isElephantBlock(board, r1, c1, r2, c2) {
    const midR = (r1 + r2) / 2;
    const midC = (c1 + c2) / 2;
    return board[midR][midC] !== 0;
}

// 查找将帅坐标
function findKingPos(board, checkRed) {
    const targetId = checkRed ? 5 : 12;
    for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 9; c++) {
            if (board[r][c] === targetId) {
                return [r, c];
            }
        }
    }
    return null;
}

// 判断将帅是否面对面（同列无遮挡）
function isKingFaceToFace(board) {
    const redKing = findKingPos(board, true);
    const blackKing = findKingPos(board, false);
    if (!redKing || !blackKing) return false;
    const [rR, rC] = redKing;
    const [bR, bC] = blackKing;
    if (rC !== bC) return false;
    const block = getBlockCount(board, rR, rC, bR, bC);
    return block === 0;
}

/**
 * 基础棋子行走规则（红上黑下翻转棋盘）
 */
export function basicCanMove(board, fromRow, fromCol, toRow, toCol) {
    if (
        fromRow < 0 || fromRow > 9 || fromCol < 0 || fromCol > 8 ||
        toRow < 0 || toRow > 9 || toCol < 0 || toCol > 8
    ) return false;

    const self = board[fromRow][fromCol];
    const target = board[toRow][toCol];
    if (self === 0) return false;
    if (fromRow === toRow && fromCol === toCol) return false;
    if (target !== 0 && isRed(self) === isRed(target)) return false;

    const dr = toRow - fromRow;
    const dc = toCol - fromCol;
    const absDr = Math.abs(dr);
    const absDc = Math.abs(dc);

    // 車
    if (self === 1 || self === 8) {
        if (dr !== 0 && dc !== 0) return false;
        return getBlockCount(board, fromRow, fromCol, toRow, toCol) === 0;
    }
    // 马
    if (self === 2 || self === 9) {
        if (!((absDr === 2 && absDc === 1) || (absDr === 1 && absDc === 2))) return false;
        return !isHorseBlock(board, fromRow, fromCol, toRow, toCol);
    }
    // 相/象
    if (self === 3 || self === 10) {
        if (!(absDr === 2 && absDc === 2)) return false;
        if (self === 3 && toRow >= 5) return false;
        if (self === 10 && toRow <= 4) return false;
        return !isElephantBlock(board, fromRow, fromCol, toRow, toCol);
    }
    // 仕/士
    if (self === 4 || self === 11) {
        if (!(absDr === 1 && absDc === 1)) return false;
        if (self === 4) {
            if (toRow > 2 || toCol < 3 || toCol > 5) return false;
        } else {
            if (toRow < 7 || toCol < 3 || toCol > 5) return false;
        }
        return true;
    }
    // 帅/将
    if (self === 5 || self === 12) {
        if (!((absDr === 1 && dc === 0) || (absDc === 1 && dr === 0))) return false;
        if (self === 5) {
            if (toRow > 2 || toCol < 3 || toCol > 5) return false;
        } else {
            if (toRow < 7 || toCol < 3 || toCol > 5) return false;
        }
        return true;
    }
    // 炮
    if (self === 6 || self === 13) {
        if (dr !== 0 && dc !== 0) return false;
        const block = getBlockCount(board, fromRow, fromCol, toRow, toCol);
        return target === 0 ? block === 0 : block === 1;
    }
    // 兵/卒
    if (self === 7 || self === 14) {
        if (self === 7) {
            if (fromRow <= 4) {
                if (dr !== 1 || dc !== 0) return false;
            } else {
                if (!((dr === 1 && dc === 0) || (absDc === 1 && dr === 0))) return false;
            }
        } else {
            if (fromRow >= 5) {
                if (dr !== -1 || dc !== 0) return false;
            } else {
                if (!((dr === -1 && dc === 0) || (absDc === 1 && dr === 0))) return false;
            }
        }
        return true;
    }
    return false;
}

// 深拷贝棋盘
export function cloneBoard(board) {
    return board.map(row => [...row]);
}

// 判断当前方是否被将军
export function isCheck(board, checkRed) {
    const kingPos = findKingPos(board, checkRed);
    if (!kingPos) return false;
    const [kr, kc] = kingPos;
    for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 9; c++) {
            const piece = board[r][c];
            if (piece === 0) continue;
            if (checkRed ? isBlack(piece) : isRed(piece)) {
                if (basicCanMove(board, r, c, kr, kc)) {
                    return true;
                }
            }
        }
    }
    return false;
}

/**
 * 完整走棋校验：
 * 1. 棋子基础走法合法
 * 2. 落子后将帅不面对面
 * 3. 落子后己方不处于将军状态（被将军必须应将）
 */
export function canMove(board, fromRow, fromCol, toRow, toCol) {
    if (!basicCanMove(board, fromRow, fromCol, toRow, toCol)) return false;

    const tempBoard = board.slice();
    tempBoard[fromRow] = board[fromRow].slice();
    if (fromRow !== toRow) tempBoard[toRow] = board[toRow].slice();
    tempBoard[toRow][toCol] = tempBoard[fromRow][fromCol];
    tempBoard[fromRow][fromCol] = 0;

    // 禁止将帅见面
    if (isKingFaceToFace(tempBoard)) return false;

    // 走后仍被将军则不能走
    const selfPiece = board[fromRow][fromCol];
    const selfIsRed = isRed(selfPiece);
    if (isCheck(tempBoard, selfIsRed)) return false;

    return true;
}


