import { CHECK_LOOP_COST, NON_CAPTURE_LIMIT, RESUMED_CHECK_COST, checkingHistory, moveKey } from './repetition.js'
import { isAttackingPiece } from './draw.js'
import { openingLines } from './selfplay-openings.js'
import { squareValues } from './evaluate/evaluate.js'
import { SearchTrace, PositionNode, MoveEdge } from './search-trace.js'

import { rankTable, fileTable, createSliderLines, createPositionState, buildPositionState, tacticalTerms, steps } from './evaluate/position-state.js'

// 中国象棋 AI
// 棋盘为标准 10x9：红方在 5-9 行，黑方在 0-4 行。
// 棋子编号：1 車，2 马，3 相，4 仕，5 帅，6 炮，7 兵，
//          8 車，9 马，10 象，11 士，12 将，13 炮，14 卒。


let allowDebug = false
let trace = null
const hashVisitTable = new Map()
let redKingPos = null
let blackKingPos = null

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
function moveToString(move) {
    const id = move.piece
    const chessName = chessDefault[move.piece]
    const { fx, fy, tx, ty } = move
    let fh = fx,
        fv = 9 - fy,
        th = tx,
        tv = 9 - ty
    let startX = fh
    let endX = th
    let north = '进'
    if (id < 8) {
        startX = 9 - fh
        endX = 9 - th
    } else {
        startX = fh + 1
        endX = th + 1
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

const signedValues = squareValues.map((rows, p) => rows.map(row => row.map(value => p < 8 ? value : -value)))
let baseScore = 0
function initKingPos(board) {
    baseScore = 0
    redKingPos = null
    blackKingPos = null
    for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < COLS; x++) {
            if (tuning.fastEvaluation) baseScore += signedValues[board[y][x]][y][x]
            if (board[y][x] === PIECE.RED_KING) {
                redKingPos = { x, y }
            }
            if (board[y][x] === PIECE.BLACK_KING) {
                blackKingPos = { x, y }
            }
        }
    }
}
const INF = 999999
const MATE_SCORE = INF - 1000
export const SEARCH_DEPTH_LIMIT = 32
const MAX_DEPTH = 10
const TIME_LIMIT = 1600
const ROWS = 10
const COLS = 9
const PIECE_MAX = 15
const TT_SIZE = 1 << 16
const TT_MASK = BigInt(TT_SIZE - 1)
const HISTORY_WEIGHT = 100
const KILLER_SLOTS = 2
const QUIESCENCE_MAX_PLY = 6
const CHECK_EXTENSION_LIMIT = 4

const MAX_PLY = 96
const MATE_THRESHOLD = MATE_SCORE - MAX_PLY
const pathHashes = Array(MAX_PLY + 2)
const checkedAt = new Uint8Array(MAX_PLY + 2)
const cyclingAt = new Uint8Array(MAX_PLY + 2)
let repetitionHits = 0
let repetitionFloor = 0

function trackCheckPath(checks, ply, move) {
    checks.moves[ply] = move
    checks.quiet[ply+1] = move.capture ? 0 : checks.quiet[ply]+1
}

// Called on a quiet evasion. A countercheck or an intervening capture cannot
// restore the same un-checked position with the same player to move.
function closesCheckLoop(checks, ply, childHash) {
    if (!checks || checks.quiet[ply+1] >= NON_CAPTURE_LIMIT-2) return false
    if (ply === 1 && repetitionFloor === 0) return checks.beforeHash === childHash
    return ply - 3 >= repetitionFloor && !checkedAt[ply-3] && checkedAt[ply-2] &&
        !checkedAt[ply-1] && childHash === pathHashes[ply-3]
}

function returningCheck(board, move, ply, defenderRed) {
    const checks = board.checks
    if (!checks || checks.quiet[ply] >= NON_CAPTURE_LIMIT-2) return false
    if (ply < repetitionFloor + 2 || checkedAt[ply] || !checkedAt[ply-1] || checkedAt[ply-2] || move.capture) return false
    const first = checks.moves[ply-2], reply = checks.moves[ply-1]
    if (first.capture || reply.capture || move.fx !== first.tx || move.fy !== first.ty ||
        move.tx !== first.fx || move.ty !== first.fy || board[reply.fy][reply.fx]) return false
    return isMoveLegal(board, createMove(board, reply.tx, reply.ty, reply.fx, reply.fy), defenderRed)
}

// Score from the checking side. Preserve draws, mate distances and the sign.
export function checkCycleScore(score, cost) {
    if (!score || Math.abs(score) >= MATE_THRESHOLD) return score
    return Math.max(score - cost, score > 0 ? 1 : 1 - MATE_THRESHOLD)
}

function searchRepetition(hash, ply, checked) {
    pathHashes[ply] = hash
    checkedAt[ply] = Number(checked)
    cyclingAt[ply] = ply > repetitionFloor ? cyclingAt[ply-1] : 0
    let occurrences = 1
    for (let prior = ply-2; prior >= repetitionFloor; prior -= 2) {
        if (pathHashes[prior] !== hash) continue
        repetitionHits++
        let sideChecked = true, opponentChecked = true
        for (let i = ply; i > prior; i -= 2) {
            sideChecked &&= Boolean(checkedAt[i])
            opponentChecked &&= Boolean(checkedAt[i-1])
        }
        if (sideChecked === opponentChecked) return 0
        cyclingAt[ply] = 1
        if (++occurrences >= 3 && sideChecked) return INF
    }
    return null
}

let usePvs = true
let useLmr = true
let useSee = false
const defaults = { fullPv: true, leanQ: true, historyLmr: true, aspiration: false, lazyOrder: false, reuseTables: true, fastEvaluation: false, compactMoves: true, packedTT: false }
let tuning = defaults
let profile = null
let verifyState = false

const PIECE = Object.freeze({
    RED_ROOK: 1,
    RED_HORSE: 2,
    RED_ELEPHANT: 3,
    RED_ADVISOR: 4,
    RED_KING: 5,
    RED_CANNON: 6,
    RED_PAWN: 7,
    BLACK_ROOK: 8,
    BLACK_HORSE: 9,
    BLACK_ELEPHANT: 10,
    BLACK_ADVISOR: 11,
    BLACK_KING: 12,
    BLACK_CANNON: 13,
    BLACK_PAWN: 14,
})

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

const ORTHOGONAL_DIRS = Object.freeze([
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
])
function isMoveLegal(board, move, redTurn) {
    if (!move || !isPieceOfSide(board[move.fy][move.fx], redTurn)) return false
    const candidate = generatePseudoMovesForPiece(board, move.fx, move.fy)
        .find(m => m.tx === move.tx && m.ty === move.ty)
    if (!candidate || candidate.piece !== move.piece || candidate.capture !== move.capture) return false
    const undo = makeMoveSafe(board, candidate)
    const legal = !isKingInCheck(board, redTurn)
    undoMoveSafe(board, undo)
    return legal
}
const HORSE_STEPS = Object.freeze([
    { dx: -2, dy: -1, legDx: -1, legDy: 0 },
    { dx: -2, dy: 1, legDx: -1, legDy: 0 },
    { dx: 2, dy: -1, legDx: 1, legDy: 0 },
    { dx: 2, dy: 1, legDx: 1, legDy: 0 },
    { dx: -1, dy: -2, legDx: 0, legDy: -1 },
    { dx: 1, dy: -2, legDx: 0, legDy: -1 },
    { dx: -1, dy: 2, legDx: 0, legDy: 1 },
    { dx: 1, dy: 2, legDx: 0, legDy: 1 },
])

const DIAGONAL_STEPS = Object.freeze([
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
])

let nodeCount = 0
let searchTimedOut = false
let zobrist = Array.from({ length: ROWS }, () =>
    Array.from({ length: COLS }, () => new Array(PIECE_MAX).fill(0n)),
)
let zobristTurn = 0n
let ttTable = new Array(TT_SIZE).fill(null)
const ttAge = new Uint32Array(TT_SIZE)
let packedTable
const bounds = ['EXACT', 'LOWER', 'UPPER']
function getPackedTable() {
    return packedTable ??= {
        keys: new BigUint64Array(TT_SIZE), depth: new Uint8Array(TT_SIZE),
        score: new Int32Array(TT_SIZE), bound: new Uint8Array(TT_SIZE),
        from: new Uint8Array(TT_SIZE), to: new Uint8Array(TT_SIZE),
    }
}
function probeTT(index, hash, board) {
    if (ttAge[index] !== generation) return null
    if (!tuning.packedTT) return ttTable[index]
    const t = getPackedTable()
    if (t.keys[index] !== hash) return null
    const from = t.from[index], to = t.to[index]
    return {hash, depth:t.depth[index], score:t.score[index], flag:bounds[t.bound[index]],
        move:createMove(board, from % 9, Math.floor(from/9), to % 9, Math.floor(to/9))}
}
function storeTT(index, hash, depth, score, flag, move) {
    if (tuning.packedTT) {
        const t = getPackedTable()
        if (ttAge[index] === generation && t.keys[index] === hash && t.depth[index] > depth) return
        t.keys[index] = hash
        t.depth[index] = depth
        t.score[index] = score
        t.bound[index] = bounds.indexOf(flag)
        t.from[index] = move.fy * 9 + move.fx
        t.to[index] = move.ty * 9 + move.tx
    } else {
        const old = ttTable[index]
        if (ttAge[index] === generation && old?.hash === hash && old.depth > depth) return
        ttTable[index] = {hash, depth, score, flag, move:cloneMove(move)}
    }
    ttAge[index] = generation
}
let generation = 0
let killerMoves = createKillerTable(MAX_DEPTH)
let historyTable = createHistoryTable()


// History keys must match across the UI and the search worker.
// SplitMix64 is used only at initialization. Consecutive xorshift32 words
// would make the low half a linear function of the high half under XOR.
let hashSeed = 0x72b51a09n
function rand64BigInt() {
    hashSeed = BigInt.asUintN(64, hashSeed + 0x9e3779b97f4a7c15n)
    let z = hashSeed
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n)
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn)
    return z ^ (z >> 31n)
}

function initZobrist() {
    for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < COLS; x++) {
            for (let p = 0; p < PIECE_MAX; p++) {
                zobrist[y][x][p] = rand64BigInt()
            }
        }
    }
    zobristTurn = rand64BigInt()
}


initZobrist()

function createKillerTable(maxDepth) {
    return Array.from({ length: maxDepth + 8 }, () => Array(KILLER_SLOTS).fill(null))
}

function createHistoryTable() {
    return new Uint16Array(90 * 90)
}

function historyIndex(fx, fy, tx, ty) {
    return (fy * 9 + fx) * 90 + ty * 9 + tx
}

function resetSearchState(maxDepth = MAX_DEPTH) {
    cyclingAt[0] = 0
    pathHashes.fill(null)
    nodeCount = 0
    searchTimedOut = false
    generation = (generation + 1) >>> 0
    if (!generation) { ttAge.fill(0); generation = 1 }
    if (!tuning.reuseTables) ttTable = new Array(TT_SIZE).fill(null)
    killerMoves = createKillerTable(maxDepth)
    if (tuning.reuseTables) historyTable.fill(0)
    else historyTable = createHistoryTable()
}

function copyBoard(board) {
    const work = board.map(row => [...row])
    work.occupied = new Uint16Array(2 * ROWS)
    work.cells = new Uint8Array(ROWS * COLS)
    work.attackingPieces = 0
    for (let y = 0; y < ROWS; y++) {
        work.cells.set(work[y], y * COLS)
        for (let x = 0; x < COLS; x++) {
            const piece = work[y][x]
            if (piece) work.occupied[(piece < 8 ? 0 : ROWS) + y] |= 1 << x
            if (isAttackingPiece(piece)) work.attackingPieces++
        }
    }
    work.lines = createSliderLines(work.cells)
    return work
}

// The same bit changes apply in reverse when undoing the move.
function toggleOccupancy(board, fx, fy, tx, ty, piece, capture) {
    board.lines[fy] ^= 1 << fx
    board.lines[10+fx] ^= 1 << fy
    if (!capture) {
        board.lines[ty] ^= 1 << tx
        board.lines[10+tx] ^= 1 << ty
    }
    const side = piece < 8 ? 0 : ROWS
    board.occupied[side + fy] ^= 1 << fx
    board.occupied[side + ty] ^= 1 << tx
    if (capture) board.occupied[ROWS - side + ty] ^= 1 << tx
}

function assertBoard(board) {
    if (!Array.isArray(board) || board.length !== ROWS) {
        throw new Error(`棋盘必须是 ${ROWS}x${COLS} 的二维数组`)
    }

    for (const row of board) {
        if (!Array.isArray(row) || row.length !== COLS) {
            throw new Error(`棋盘必须是 ${ROWS}x${COLS} 的二维数组`)
        }
    }
}

function inBoard(x, y) {
    return x >= 0 && x < COLS && y >= 0 && y < ROWS
}

function isRedPiece(piece) {
    return piece >= PIECE.RED_ROOK && piece <= PIECE.RED_PAWN
}

function isBlackPiece(piece) {
    return piece >= PIECE.BLACK_ROOK && piece <= PIECE.BLACK_PAWN
}

function isPieceOfSide(piece, redTurn) {
    return redTurn ? isRedPiece(piece) : isBlackPiece(piece)
}

function isEnemyPiece(piece, redTurn) {
    return piece !== 0 && !isPieceOfSide(piece, redTurn)
}

function isKing(piece) {
    return piece === PIECE.RED_KING || piece === PIECE.BLACK_KING
}

function getVal(piece) {
    return PIECE_VALUE[piece] || 0
}

function inPalace(x, y, redTurn) {
    if (x < 3 || x > 5) return false
    return redTurn ? y >= 7 && y <= 9 : y >= 0 && y <= 2
}

function canPawnMoveSideways(piece, y) {
    if (piece === PIECE.RED_PAWN) return y <= 4
    if (piece === PIECE.BLACK_PAWN) return y >= 5
    return false
}

function calcFullZobrist(board, redTurn) {
    let hash = 0n
    for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < COLS; x++) {
            const piece = board[y][x]
            if (piece !== 0) hash ^= zobrist[y][x][piece]
        }
    }
    if (redTurn) hash ^= zobristTurn
    return hash
}

function updateZobristMake(hash, fx, fy, tx, ty, piece, capture) {
    hash ^= zobrist[fy][fx][piece]
    if (capture !== 0) hash ^= zobrist[ty][tx][capture]
    hash ^= zobrist[ty][tx][piece]
    hash ^= zobristTurn
    return hash
}

function ttIndex(hash) {
    return Number(hash & TT_MASK)
}

function createMove(board, fx, fy, tx, ty) {
    return {

        fx,
        fy,
        tx,
        ty,
        piece: board[fy][fx],
        capture: board[ty][tx],
    }
}

function cloneMove(move) {
    if (!move) return null
    return {
        ...move
    }
}

function moveEqual(a, b) {
    if (!a || !b) return false

    const afx = a.fx
    const afy = a.fy
    const atx = a.tx
    const aty = a.ty
    const bfx = b.fx
    const bfy = b.fy
    const btx = b.tx
    const bty = b.ty

    return afx === bfx && afy === bfy && atx === btx && aty === bty
}

// Precompute destinations in the same order as the original generator. Only
// blockers and destination ownership depend on the current position.
function stepDestinations(piece, sq) {
    const x = sq % 9, y = Math.floor(sq / 9), red = isRedPiece(piece)
    const kind = red ? piece : piece - 7
    const steps = []
    function add(dx, dy, block = -1) {
        const tx = x + dx, ty = y + dy
        if (!inBoard(tx, ty)) return
        if ((kind === PIECE.RED_ADVISOR || kind === PIECE.RED_KING) && !inPalace(tx, ty,red)) return
        if (kind === PIECE.RED_ELEPHANT && (red ? ty<5 : ty>4)) return
        steps.push({tx, ty, to: ty * 9 + tx,block})
    }
    if (kind === PIECE.RED_HORSE) for (const {dx, dy,legDx, legDy} of HORSE_STEPS) add(dx, dy,sq+legDy*9+legDx)
    if (kind === PIECE.RED_ELEPHANT) for (const [dx, dy] of DIAGONAL_STEPS) add(2*dx,2*dy,sq+dy*9+dx)
    if (kind === PIECE.RED_ADVISOR) for (const [dx, dy] of DIAGONAL_STEPS) add(dx, dy)
    if (kind === PIECE.RED_KING) for (const [dx, dy] of ORTHOGONAL_DIRS) add(dx, dy)
    if (kind === PIECE.RED_PAWN) {
        add(0,red ? -1 : 1)
        if (canPawnMoveSideways(piece, y)) { add(-1,0); add(1,0) }
    }
    return steps
}
const pieceSteps = Array.from({length: 15}, (_,piece) =>
    Array.from({length:90}, (_,sq) => stepDestinations(piece, sq)))

function generatePseudoMovesForPiece(board, x, y, capturesOnly, moves = [], destinations = null) {
    const piece = board[y][x], red = isRedPiece(piece), sq = y * 9 + x
    const cannon = piece === PIECE.RED_CANNON || piece === PIECE.BLACK_CANNON
    if (cannon || piece === PIECE.RED_ROOK || piece === PIECE.BLACK_ROOK) {
        for (let axis = 0; axis < 2; axis++) {
            const vertical = axis === 1
            const table = vertical ? fileTable : rankTable
            const entry = vertical ? board.lines[10+x]*10+y : board.lines[y]*9+x
            const from = vertical ? y : x
            for (let d = 0; d < 2; d++) {
                const first = d === 0 ? table.firstPositive[entry] : table.firstNegative[entry]
                if (!capturesOnly) {
                    const step = d === 0 ? 1 : -1
                    const end = first >= 0 ? first : d === 0 ? (vertical ? ROWS : COLS) : -1
                    for (let target = from+step; target !== end; target += step) {
                        const tx = vertical ? x : target, ty = vertical ? target : y
                        if (!destinations || destinations[ty*9+tx]) moves.push(createMove(board,x,y,tx,ty))
                    }
                }
                const target = cannon ? (d === 0 ? table.positive[entry] : table.negative[entry]) : first
                if (target < 0) continue
                const tx = vertical ? x : target, ty = vertical ? target : y
                const victim = board[ty][tx]
                if (isEnemyPiece(victim, red) && !isKing(victim) && (!destinations || destinations[ty*9+tx]))
                    moves.push(createMove(board,x,y,tx,ty))
            }
        }
    } else {
        for (const {tx, ty, to, block} of pieceSteps[piece][sq]) {
            if (destinations && !destinations[to]) continue
            if (block >= 0 && board.cells[block]) continue
            const target = board.cells[to]
            if (target ? isEnemyPiece(target, red) && !isKing(target) : !capturesOnly)
                moves.push(createMove(board, x, y,tx, ty))
        }
    }
    return moves
}

// Reverse horse geometry is fixed; only occupancy and the leg change during search.
const horseAttackers = Array.from({ length: 90 }, (_, square) => {
    const x = square % 9, y = Math.floor(square / 9)
    return HORSE_STEPS.flatMap(({dx, dy, legDx, legDy}) => {
        const hx = x - dx, hy = y - dy
        return inBoard(hx, hy) ? [{hx, hy, lx: hx + legDx, ly: hy + legDy}] : []
    })
})

// A non-king move must neutralize at least the first checker. Final king
// safety handles additional checkers, pins, and newly opened attack lines.
const evasionFilter = { targets: new Uint8Array(90), screen: -1 }
function recordCheck(filter, from, checker, stride = 0, screen = -1, leg = -1) {
    if (filter) {
        filter.targets.fill(0)
        filter.targets[checker] = 1
        filter.screen = screen
        if (leg >= 0) filter.targets[leg] = 1
        if (stride) {
            for (let sq = from + stride; sq !== checker; sq += stride) filter.targets[sq] = 1
        }
    }
    return true
}

function isSquareAttacked(board, x, y, byRed, filter) {
    const enemyRook = byRed ? PIECE.RED_ROOK : PIECE.BLACK_ROOK
    const enemyHorse = byRed ? PIECE.RED_HORSE : PIECE.BLACK_HORSE
    const enemyCannon = byRed ? PIECE.RED_CANNON : PIECE.BLACK_CANNON
    const enemyPawn = byRed ? PIECE.RED_PAWN : PIECE.BLACK_PAWN
    const enemyKing = byRed ? PIECE.RED_KING : PIECE.BLACK_KING

    const from = y*9+x
    for (let axis = 0; axis < 2; axis++) {
        const vertical = axis === 1
        const table = vertical ? fileTable : rankTable
        const entry = vertical ? board.lines[10+x]*10+y : board.lines[y]*9+x
        const origin = vertical ? x : y*9
        const stride = vertical ? 9 : 1
        for (let d = 0; d < 2; d++) {
            const first = d === 0 ? table.firstPositive[entry] : table.firstNegative[entry]
            if (first < 0) continue
            const screen = origin + stride*first
            const p = board.cells[screen]
            const step = d === 0 ? stride : -stride
            if (p === enemyRook || (p === enemyKing && (vertical || Math.abs(screen-from) === 1)))
                return recordCheck(filter, from, screen, step)
            const second = d === 0 ? table.positive[entry] : table.negative[entry]
            if (second >= 0 && board.cells[origin+stride*second] === enemyCannon)
                return recordCheck(filter, from, origin+stride*second, step, screen)
        }
    }

    // =====================
    // HORSE
    // =====================
    for (const {hx, hy, lx, ly} of horseAttackers[y*9+x]) {
        if (board[hy][hx] === enemyHorse && board[ly][lx] === 0) return recordCheck(filter, y*9+x, hy*9+hx, 0, -1, ly*9+lx)
    }

    // =====================
    // PAWN
    // =====================
    if (byRed) {
        if (inBoard(x, y + 1) && board[y + 1][x] === enemyPawn) return recordCheck(filter, y*9+x, (y+1)*9+x)

        if (y <= 4) {
            if (inBoard(x - 1, y) && board[y][x - 1] === enemyPawn) return recordCheck(filter, y*9+x, y*9+x-1)
            if (inBoard(x + 1, y) && board[y][x + 1] === enemyPawn) return recordCheck(filter, y*9+x, y*9+x+1)
        }
    } else {
        if (inBoard(x, y - 1) && board[y - 1][x] === enemyPawn) return recordCheck(filter, y*9+x, (y-1)*9+x)

        if (y >= 5) {
            if (inBoard(x - 1, y) && board[y][x - 1] === enemyPawn) return recordCheck(filter, y*9+x, y*9+x-1)
            if (inBoard(x + 1, y) && board[y][x + 1] === enemyPawn) return recordCheck(filter, y*9+x, y*9+x+1)
        }
    }

    return false
}

function isKingInCheck(board, redTurn, filter) {
    const kingPos = redTurn ? redKingPos : blackKingPos
    if (!kingPos) return true
    return isSquareAttacked(board, kingPos.x, kingPos.y, !redTurn, filter)
}

function generatePseudoMoves(board, redTurn, capturesOnly = false, filter = null) {
    const started = profile ? performance.now() : 0
    const moves = []

    for (let y = 0; y < ROWS; y++) {
        let mask = board.occupied[(redTurn ? 0 : ROWS) + y]
        while (mask) {
            const x = 31 - Math.clz32(mask & -mask)
            mask &= mask - 1
            const targets = filter && !isKing(board[y][x]) && y*9+x !== filter.screen ? filter.targets : null
            if (tuning.compactMoves) generatePseudoMovesForPiece(board, x, y, capturesOnly, moves, targets)
            else moves.push(...generatePseudoMovesForPiece(board, x, y, capturesOnly, [], targets))
        }
    }

    if (verifyState && filter) {
        const legal = generateLegalMoves(board, redTurn)
        for (const reply of legal) {
            if (!moves.some(move => moveEqual(move, reply))) throw new Error('Missing legal check evasion')
        }
    }
    if (profile) profile.moveGenMs += performance.now() - started
    return moves
}
function makeMoveSafe(board, move) {
    const fx = move.fx
    const fy = move.fy
    const tx = move.tx
    const ty = move.ty

    const piece = board[fy][fx]
    const capture = board[ty][tx]

    if (capture && isAttackingPiece(capture)) board.attackingPieces--
    toggleOccupancy(board, fx, fy, tx, ty, piece, capture)
    board.cells[ty*COLS+tx] = piece
    board.cells[fy*COLS+fx] = 0
    board[ty][tx] = piece
    board[fy][fx] = 0

    if (piece === PIECE.RED_KING) redKingPos = { x: tx, y: ty }
    if (piece === PIECE.BLACK_KING) blackKingPos = { x: tx, y: ty }

    if (tuning.fastEvaluation) baseScore += signedValues[piece][ty][tx] - signedValues[piece][fy][fx] - signedValues[capture][ty][tx]
    return tuning.compactMoves ? move : { fx, fy, tx, ty, piece, capture }
}
function undoMoveSafe(board, undo) {
    if (undo.capture && isAttackingPiece(undo.capture)) board.attackingPieces++
    if (tuning.fastEvaluation) baseScore += signedValues[undo.piece][undo.fy][undo.fx] -
        signedValues[undo.piece][undo.ty][undo.tx] + signedValues[undo.capture][undo.ty][undo.tx]
    toggleOccupancy(board, undo.fx, undo.fy, undo.tx, undo.ty, undo.piece, undo.capture)
    board.cells[undo.fy*COLS+undo.fx] = undo.piece
    board.cells[undo.ty*COLS+undo.tx] = undo.capture
    board[undo.fy][undo.fx] = undo.piece
    board[undo.ty][undo.tx] = undo.capture
    if (undo.piece === PIECE.RED_KING) redKingPos = { x: undo.fx, y: undo.fy }
    if (undo.piece === PIECE.BLACK_KING) blackKingPos = { x: undo.fx, y: undo.fy }
    if (undo.capture === PIECE.RED_KING) redKingPos = { x: undo.tx, y: undo.ty }
    if (undo.capture === PIECE.BLACK_KING) blackKingPos = { x: undo.tx, y: undo.ty }
}

// From a non-checked position, pushing a distant pawn off the king's rank
// and file cannot uncover a slider, expose a horse leg or create a cannon screen.
function hasSafePawnPush(board, red) {
    const king = red ? redKingPos : blackKingPos
    const pawn = red ? PIECE.RED_PAWN : PIECE.BLACK_PAWN
    const dy = red ? -1 : 1
    const first = red ? 6 : 3
    for (let y = first; red ? y > 0 : y < 9; y += dy) {
        if (Math.abs(y - king.y) < 3 || y + dy === king.y) continue
        for (let x = 0; x < 9; x += y === first ? 2 : 1) {
            if (x !== king.x && board[y][x] === pawn && board[y+dy][x] === 0) return true
        }
    }
    return false
}

function hasLegalMove(board, redTurn) {
    const king = redTurn ? redKingPos : blackKingPos
    if (!king) return false
    // Most positions have a free palace square. Try these before scanning other pieces.
    for (const [dx, dy] of ORTHOGONAL_DIRS) {
        const tx = king.x + dx, ty = king.y + dy
        if (!inPalace(tx, ty, redTurn) || board[ty][tx] !== 0) continue
        const undo = makeMoveSafe(board, createMove(board, king.x, king.y, tx, ty))
        const safe = !isKingInCheck(board, redTurn)
        undoMoveSafe(board, undo)
        if (safe) return true
    }
    for (let y = 0; y < ROWS; y++) {
        let mask = board.occupied[(redTurn ? 0 : ROWS) + y]
        while (mask) {
            const x = 31 - Math.clz32(mask & -mask)
            mask &= mask - 1
            for (const move of generatePseudoMovesForPiece(board, x, y)) {
                const undo = makeMoveSafe(board, move)
                const safe = !isKingInCheck(board, redTurn)
                undoMoveSafe(board, undo)
                if (safe) return true
            }
        }
    }
    return false
}

// A side with no legal move loses even when the last attacking piece is gone.
function scoreWithoutAttackers(board, redTurn, ply) {
    return hasLegalMove(board, redTurn) ? 0 : -MATE_SCORE + ply
}

function staticSideScore(board, redTurn, ply, hash) {
    if (!board.attackingPieces) return scoreWithoutAttackers(board, redTurn, ply)
    return (redTurn ? 1 : -1) * evaluateBoard(board, hash)
}

function generateLegalMoves(board, redTurn, capturesOnly = false, filter = null) {
    const pseudoMoves = generatePseudoMoves(board, redTurn, capturesOnly, filter)
    const legalMoves = []

    for (const move of pseudoMoves) {
        // if (!isPawnMoveLegalByRiver(move.piece, move.fx, move.fy, move.tx, move.ty)) continue

        const undo = makeMoveSafe(board, move)
        if (!isKingInCheck(board, redTurn)) {
            legalMoves.push(move)
        }
        undoMoveSafe(board, undo)
    }

    return legalMoves
}

function countLinePieces(board, fx, fy, tx, ty) {
    if (fx !== tx && fy !== ty) return -1

    const dx = Math.sign(tx - fx)
    const dy = Math.sign(ty - fy)
    let x = fx + dx
    let y = fy + dy
    let count = 0

    while (x !== tx || y !== ty) {
        if (board[y][x] !== 0) count++
        x += dx
        y += dy
    }

    return count
}

const evaluationState = createPositionState()
const EVAL_CACHE_SIZE = 1 << 17
const EVAL_CACHE_MASK = BigInt(EVAL_CACHE_SIZE - 1)
const evalKeys = Array(EVAL_CACHE_SIZE)
const evalScores = new Int32Array(EVAL_CACHE_SIZE)
let dangerEnabled = true

function blockedPalaceExits(board, state, red) {
    const center = (red ? 8 : 1) * 9 + 4
    const occupier = board[center]
    if (!occupier || isRedPiece(occupier) !== red || isKing(occupier)) return 0
    let blocked = 0
    for (let i = 0; i < state.count; i++) {
        const sq = state.squares[i], piece = board[sq]
        if (isRedPiece(piece) !== red) continue
        const kind = (piece - 1) % 7 + 1
        if (kind === 2) {
            if (steps[piece][sq].some(step => step.to === center && (step.block < 0 || !board[step.block]))) blocked++
        } else if ((kind === 1 || kind === 6) &&
            (Math.floor(sq / 9) === Math.floor(center / 9) || sq % 9 === center % 9) &&
            countLinePieces(board, sq % 9, Math.floor(sq / 9), center % 9, Math.floor(center / 9)) === 0) {
            blocked++
        } else if (kind === 5 && steps[piece][sq].some(step => step.to === center)) blocked++
    }
    return blocked
}

function evaluateBoard(board, hash) {
    const started = profile ? performance.now() : 0
    if (profile) profile.evalCalls++
    const slot = hash === undefined ? -1 : Number(hash & EVAL_CACHE_MASK)
    if (slot >= 0 && evalKeys[slot] === hash) {
        if (profile) { profile.evalHits++; profile.evalMs += performance.now() - started }
        return evalScores[slot]
    }
    const buildStart = profile ? performance.now() : 0
    const state = buildPositionState(board, evaluationState, !tuning.fastEvaluation, board.lines)
    const tacticsStart = profile ? performance.now() : 0
    let score = (tuning.fastEvaluation ? baseScore : state.material + state.pst) + tacticalTerms(state, dangerEnabled)
    if (profile) {
        profile.evalBuildMs += tacticsStart - buildStart
        profile.evalTacticsMs += performance.now() - tacticsStart
    }
    let development = 0
    for (let i = 0; i < state.count; i++) {
        const sq = state.squares[i], piece = state.board[sq]
        const x = sq % 9, y = Math.floor(sq / 9)
        const red = isRedPiece(piece)
        const sign = red ? 1 : -1
        const homeY = red ? 9 : 0
        const forwardY = red ? 9 - y : y
        let bonus = 0

        switch (piece) {
            case PIECE.RED_ADVISOR:
            case PIECE.BLACK_ADVISOR:
                if (x === 4 && y === homeY - (red ? 1 : -1)) bonus = 48
                else if (x >= 3 && x <= 5) bonus = 18
                break

            case PIECE.RED_ELEPHANT:
            case PIECE.BLACK_ELEPHANT:
                if (x === 4 && y === homeY - (red ? 2 : -2)) bonus = 42
                else if ((x === 2 || x === 6) && y === homeY - (red ? 2 : -2)) bonus = 30
                else if (x === 2 || x === 6) bonus = 12
                break

            case PIECE.RED_ROOK:
            case PIECE.BLACK_ROOK:
                if (forwardY === 0 && (x === 0 || x === 8) &&
                    board[y][x === 0 ? 1 : 7] === (red ? PIECE.RED_HORSE : PIECE.BLACK_HORSE)) {
                    development -= sign * 18
                }
                let linePawns = 0
                let ownPawns = 0
                for (let rank = 0; rank < 10; rank++) {
                    const linePiece = board[rank][x]
                    if (!linePiece || (linePiece - 1) % 7 + 1 !== 7) continue
                    linePawns++
                    ownPawns += (linePiece <= 7) === red
                }
                bonus += 4 * state.mobility[sq] + (linePawns === 0 ? 14 : ownPawns === 0 ? 7 : 0)
                break
            case PIECE.RED_HORSE:
            case PIECE.BLACK_HORSE:
                if (forwardY === 0 && (x === 1 || x === 7)) development -= sign * 14
                if (forwardY >= 2) bonus += 24
                if (x >= 2 && x <= 6) bonus += 18
                bonus += 5 * state.mobility[sq]
                break

            case PIECE.RED_CANNON:
            case PIECE.BLACK_CANNON:
                if (x === 4) bonus = 48
                else if (x === 3 || x === 5) bonus = 22

                const enemyKing = red ? blackKingPos : redKingPos
                if (enemyKing && enemyKing.x === x) {
                    const blockers = countLinePieces(board, x, y, enemyKing.x, enemyKing.y)
                    if (blockers === 1) bonus += 55
                    else if (blockers === 0 && Math.abs(y - enemyKing.y) > 1) bonus += 24
                }
                break

            default:
                break
        }

        score += red ? bonus : -bonus
    }
    for (const red of [true, false]) {
        score += (red ? 1 : -1) * 12 * Math.min(3, blockedPalaceExits(board, state, red))
    }
    for (const red of [true, false]) {
        const sign = red ? 1 : -1
        const rooks = [], horses = []
        for (let i = 0; i < state.count; i++) {
            const sq = state.squares[i], piece = board[sq]
            if (isRedPiece(piece) !== red) continue
            const kind = (piece - 1) % 7 + 1
            if (kind === 1) rooks.push(sq)
            if (kind === 2) horses.push(sq)
        }
        let coordination = 0
        if (rooks.length >= 2) {
            const [first, second] = rooks
            if ((Math.floor(first / 9) === Math.floor(second / 9) || first % 9 === second % 9) &&
                countLinePieces(board, first % 9, Math.floor(first / 9), second % 9, Math.floor(second / 9)) === 0) coordination += 16
        }
        if (horses.length >= 2) {
            const [first, second] = horses
            const piece = red ? PIECE.RED_HORSE : PIECE.BLACK_HORSE
            if (steps[piece][first].some(step => step.to === second && (step.block < 0 || !board[step.block]))) coordination += 12
        }
        const side = red ? 0 : 1
        let palace = 0
        for (let y = red ? 0 : 7; y < (red ? 3 : 10); y++) for (let x = 3; x <= 5; x++) {
            if (state.attacks[side * 90 + y * 9 + x]) palace++
        }
        coordination += 2 * Math.min(6, palace)
        score += sign * coordination
    }
    score += Math.sign(development) * Math.round(Math.abs(development) * Math.max(0, state.phase - 8) / 8)
    if (slot >= 0) { evalKeys[slot] = hash; evalScores[slot] = score }
    if (profile) profile.evalMs += performance.now() - started
    return score
}

function scoreMove(move, ply) {
    const { fx, fy, tx, ty } = move
    const { piece, capture } = move

    if (capture !== 0) {
        return 500_000 + getVal(capture) * 16 - getVal(piece)
    }

    const killers = killerMoves[ply] || []
    if (moveEqual(move, killers[0])) return 400_000
    if (moveEqual(move, killers[1])) return 390_000
    return historyTable[historyIndex(fx, fy, tx, ty)]
}

// Local exchange minimax: either decline the recapture or choose a legal one.
// Re-generating on the changed board accounts for newly opened rook/cannon lines.
function exchangeGain(board, red, tx, ty, deadline) {
    let best = 0
    for (const move of generatePseudoMoves(board, red, true)) {
        if (move.tx !== tx || move.ty !== ty) continue
        if (Date.now() >= deadline) return null
        const undo = makeMoveSafe(board, move)
        try {
            if (isKingInCheck(board, red)) continue
            const reply = exchangeGain(board, !red, tx, ty, deadline)
            if (reply === null) return null
            best = Math.max(best, getVal(undo.capture) - reply)
        } finally {
            undoMoveSafe(board, undo)
        }
    }
    return best
}

function orderMoves(moves, board, ttMove, ply, pvMove, deadline, lazy = false) {
    const started = profile ? performance.now() : 0
    for (let i = 0; i < moves.length; i++) {
        const move = moves[i]
        if (moveEqual(move, ttMove)) {
            move.orderScore = 1_000_001
            continue
        }
        if (pvMove && moveEqual(move, pvMove)) {
            move.orderScore = 1_000_002
            continue
        }
        // Order already-legal root candidates just below the previous PV. A
        // study never changes the score, repetition costs or search window.
        if (ply === 0 && tuning.endgameHint !== undefined && tuning.endgameHint === moveKey(move.fx, move.fy, move.tx, move.ty)) {
            move.orderScore = 700_000
            continue
        }
        move.orderScore = scoreMove(move, ply)
        if (useSee && deadline && move.capture && getVal(move.piece) > getVal(move.capture)) {
            const start = profile ? performance.now() : 0
            const undo = makeMoveSafe(board, move)
            try {
                const reply = exchangeGain(board, !isRedPiece(move.piece), move.tx, move.ty, deadline)
                if (reply !== null && reply > getVal(move.capture)) move.orderScore = -reply
            } finally {
                undoMoveSafe(board, undo)
            }
            if (profile) { profile.seeCalls++; profile.seeMs += performance.now() - start }
        }


    }
    if (!lazy) moves.sort((a, b) => b.orderScore - a.orderScore)
    if (profile) profile.sortMs += performance.now() - started

}

function rememberCutoffMove(move, depth, ply) {

    // ======================
    // killer table
    // ======================
    if (move.capture !== 0) return

    const killers = killerMoves[ply]

    if (!killers) return

    if (!moveEqual(move, killers[0])) {
        killers[1] = killers[0]
        killers[0] = cloneMove(move)
    }

    // ======================
    // history table
    // ======================
    const { fx, fy, tx, ty } = move

    historyTable[historyIndex(fx, fy, tx, ty)] = Math.min(32000, historyTable[historyIndex(fx, fy, tx, ty)] + HISTORY_WEIGHT + depth * depth)
}

function quiescence(board, alpha, beta, color, hash, deadline, ply, qDepth = 0, limit = QUIESCENCE_MAX_PLY) {
    if (verifyState) verifyNode(board, hash, color > 0)
    if (ply >= MAX_PLY) limit = qDepth
    if (profile) profile.qnodes++
    const checkTime = (nodeCount++ & 127) === 0
    if (!board.attackingPieces) return scoreWithoutAttackers(board, color > 0, ply)
    if (checkTime && Date.now() >= deadline) {
        searchTimedOut = true
        return color * evaluateBoard(board, hash)
    }
    if (searchTimedOut) return color * evaluateBoard(board, hash)


    const checkStart = profile ? performance.now() : 0
    const filter = tuning.leanQ ? evasionFilter : null
    const inCheck = isKingInCheck(board, color > 0, filter)
    const repeated = searchRepetition(hash, ply, inCheck)
    if (repeated !== null) return repeated
    if (profile) profile.qCheckMs += performance.now() - checkStart
    if (!inCheck) {
        const pawnCanMove = tuning.leanQ && hasSafePawnPush(board, color > 0)
        if (!pawnCanMove && !hasLegalMove(board, color > 0)) return -MATE_SCORE + ply
    }
    let bestScore = inCheck ? -MATE_SCORE + ply : color * evaluateBoard(board, hash)
    if (!inCheck) {
        if (qDepth >= limit || bestScore >= beta) return bestScore
        if (bestScore > alpha) alpha = bestScore
    }
    const genStart = profile ? performance.now() : 0
    const moves = tuning.leanQ ? generatePseudoMoves(board, color > 0, !inCheck, inCheck ? filter : null) : generateLegalMoves(board, color > 0, !inCheck)
    if (profile) {
        profile.qGenMs += performance.now() - genStart
        profile.qGenerated += moves.length
    }
    if (!moves.length) return bestScore

    // Freeze all ordering scores before searching: child searches can change history.
    const orderStart = profile ? performance.now() : 0
    let bestIndex = 0
    for (let i = 0; i < moves.length; i++) {
        moves[i].orderScore = scoreMove(moves[i], ply)
        if (moves[i].orderScore > moves[bestIndex].orderScore) bestIndex = i
    }
    const first = moves[bestIndex]
    if (profile) {
        profile.qLists++
        profile.sortMs += performance.now() - orderStart
    }

    for (let i = 0; i < moves.length; i++) {
        // Stable sort retains generation order for equal scores, including the first.
        if (i === 1 && moves.length > 2) {
            const sortStart = profile ? performance.now() : 0
            moves.sort((a, b) => b.orderScore - a.orderScore)
            if (profile) {
                profile.qSortedLists++
                profile.sortMs += performance.now() - sortStart
            }
        }
        const move = i === 0 ? first : moves.length === 2 ? moves[1-bestIndex] : moves[i]
        if (!inCheck && bestScore + getVal(move.capture) + 200 <= alpha &&
            !(board.attackingPieces === 1 && isAttackingPiece(move.capture))) {
            if (profile) profile.qDeltaSkipped++
            continue
        }

        const undo = makeMoveSafe(board, move)

        if (tuning.leanQ && isKingInCheck(board, color > 0)) {
            if (profile) {
                profile.qIllegal++
                if (inCheck) profile.qIllegalEvasions++
            }
            undoMoveSafe(board, undo)
            continue
        }
        const childHash = updateZobristMake(
            hash,
            undo.fx, undo.fy, undo.tx, undo.ty,
            undo.piece,
            undo.capture
        )

        if (profile) profile.qSearched++
        // At the horizon still evaluate every legal evasion before stopping.
        if (board.checks) trackCheckPath(board.checks, ply, move)
        const restored = inCheck && !move.capture && closesCheckLoop(board.checks, ply, childHash)
        let score = qDepth >= limit ? -staticSideScore(board, color < 0, ply + 1, childHash) : -quiescence(
            board,
            -beta,
            restored ? Math.min(INF, -alpha + CHECK_LOOP_COST) : -alpha,
            -color,
            childHash,
            deadline,
            ply + 1,
            qDepth + 1, limit
        )
        if (restored) score = -checkCycleScore(-score, CHECK_LOOP_COST)

        undoMoveSafe(board, undo)

        if (searchTimedOut) break
        if (score > bestScore) bestScore = score
        if (score > alpha) alpha = score
        if (alpha >= beta) {
            if (profile) {
                profile.qCutoffs++
                if (i === 0) profile.qFirstCutoffs++
                profile.qUnvisited += moves.length - i - 1
            }
            break
        }
    }
    return bestScore
}


// Preserve the completed iteration before deeper searches overwrite TT entries.
const pvRows = Array.from({length: MAX_PLY + 1}, () => [])
const pvLengths = new Uint8Array(MAX_PLY + 1)
let lastPv = []

function saveVariation(ply, move) {
    const row = pvRows[ply]
    row[0] = move
    const count = pvLengths[ply + 1] || 0
    for (let i = 0; i < count; i++) row[i + 1] = pvRows[ply + 1][i]
    pvLengths[ply] = count + 1
}

function completedVariation(board, hash, depth, red) {
    const result = []
    const stack = []
    try {
        for (let ply = 0; ply < depth; ply++) {
            const entry = ply < pvLengths[0] ? null : probeTT(ttIndex(hash), hash, board)
            const move = ply < pvLengths[0] ? pvRows[0][ply] : entry?.hash === hash && entry.flag === 'EXACT' ? entry.move : null
            if (!move || !isPieceOfSide(board[move.fy][move.fx], red) || !isMoveLegal(board, move, red)) break
            red = !red
            result.push({hash, move})
            stack.push(makeMoveSafe(board, move))
            hash = updateZobristMake(hash, move.fx, move.fy, move.tx, move.ty, move.piece, move.capture)
        }
    } finally {
        while (stack.length) undoMoveSafe(board, stack.pop())
    }
    return result
}

function allowedRootMove(move, banned) {
    return !banned?.length || !banned.includes(moveKey(move.fx, move.fy, move.tx, move.ty))
}

// A quiet horse attack on a palace exit can set up mate on the next move.
function horseAttacksPalace(board, move) {
    if (move.piece !== PIECE.RED_HORSE && move.piece !== PIECE.BLACK_HORSE) return false
    const king = move.piece === PIECE.RED_HORSE ? blackKingPos : redKingPos
    if (!king || Math.abs(move.tx - king.x) + Math.abs(move.ty - king.y) > 4) return false
    for (const [dx, dy] of ORTHOGONAL_DIRS) {
        const x = king.x + dx, y = king.y + dy
        if (!inPalace(x, y, move.piece === PIECE.BLACK_HORSE)) continue
        const hx = x - move.tx, hy = y - move.ty
        if (Math.abs(hx * hy) === 2 && !board[move.ty + Math.trunc(hy / 2)][move.tx + Math.trunc(hx / 2)]) return true
    }
    return false
}

function pawnThreats(board, x, y, red) {
    const pawn = red ? 7 : 14
    return board[y + (red ? 1 : -1)]?.[x] === pawn ||
        ((red ? y <= 4 : y >= 5) && (board[y][x-1] === pawn || board[y][x+1] === pawn))
}

function minorDefender(board, x, y, red) {
    if (pawnThreats(board, x, y, red)) return true
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
        if (inPalace(x, y, red) && board[y+dy]?.[x+dx] === (red ? 4 : 11)) return true
        if ((red ? y >= 5 : y <= 4) && !board[y+dy]?.[x+dx] &&
            board[y+2*dy]?.[x+2*dx] === (red ? 3 : 10)) return true
    }
    return false
}

// Called after a quiet move. The old and new pawn attack origins are unchanged.
function quietReason(board, move) {
    if (!board.endgameQuiet) return null
    const {fx, fy, tx, ty, piece} = move
    const red = piece < 8
    const kind = red ? piece : piece - 7
    if (kind === 5 && fx !== tx) {
        const king = red ? blackKingPos : redKingPos
        if (king && Math.abs(tx - king.x) === 1 && !board[king.y][tx] &&
            countLinePieces(board, tx, ty, tx, king.y) === 0) return 'palaceFile'
    }
    if (kind === 2 && minorDefender(board, fx, fy, !red) &&
        !minorDefender(board, tx, ty, !red) && !isSquareAttacked(board, tx, ty, !red)) return 'horseRetreat'
    if (kind === 7 && fy !== ty && (red ? ty <= 4 : ty >= 5)) {
        const enemy = target => target && isPieceOfSide(target, !red) && getVal(target) > getVal(piece)
        const count = [board[ty][tx-1], board[ty][tx+1], board[ty + (red ? -1 : 1)]?.[tx]].filter(enemy).length
        if (count >= 2) return 'pawnFork'
    }
    return null
}

function protectQuiet(board, move) {
    const reason = quietReason(board, move)
    if (reason && profile) {
        profile.quietProtections ??= {}
        profile.quietProtections[reason] = (profile.quietProtections[reason] ?? 0) + 1
    }
    return !!reason
}

function searchRoot(board, depth, alpha, beta, color, hash, deadline, position, pvMove, visits, rootMoves) {

    pvLengths[0] = 0
    let bestMove = null
    let bestScore = -INF

    const evading = isKingInCheck(board, color > 0)
    let legalCount = 0
    const moves = rootMoves.slice()

    orderMoves(moves, board, null, 0, pvMove, deadline)

    for (let i = 0; i < moves.length; i++) {

        const move = moves[i]
        if (Date.now() >= deadline) {
            searchTimedOut = true
            break
        }
        // 去掉被将军的棋
        if (board.checks) trackCheckPath(board.checks, 0, move)
        const undo = makeMoveSafe(board, move)
        legalCount++
        const childHash = updateZobristMake(
            hash,
            undo.fx, undo.fy, undo.tx, undo.ty,
            undo.piece,
            undo.capture
        )
        let edge
        if (allowDebug) {
            edge = new MoveEdge()
            edge.move = cloneMove(move)
            edge.moveName = moveToString(move)
            position.edges.push(edge)
            trace.stack.push(edge)
        }
        // Avoid repeating a played position when a comparable alternative exists.
        const resumed = board.checks?.resumedMove === move
        const repeatCost = 48 * Math.min(3, visits.get(childHash) || 0) || (resumed ? RESUMED_CHECK_COST : 0)
        const childAlpha = repeatCost ? -INF : alpha
        const childBeta = repeatCost ? INF : beta
        const palaceThreat = horseAttacksPalace(board, move)
        const childDepth = depth - 1 + (palaceThreat ? 2 : 0)
        let score
        if (repeatCost || !usePvs || bestMove === null) {
            score = -negamax(
                board,
                childDepth,
                -childBeta,
                -childAlpha,
                -color,
                childHash,
                deadline,
                1,
                move
            )
        } else {
            const reduce = useLmr && tuning.historyLmr && depth >= 4 && legalCount > 8 && !evading &&
                !move.capture && move.orderScore < 64 && !palaceThreat && !isKingInCheck(board, color < 0) &&
                !protectQuiet(board, move)
            if (profile) {
                if (reduce) profile.lmrTrials++
                if (beta - alpha > 1) profile.pvsTrials++
            }
            score = -negamax(
                board,
                childDepth - Number(reduce),
                -childAlpha - 1,
                -childAlpha,
                -color,
                childHash,
                deadline,
                1,
                null
            )
            if (reduce && score > childAlpha) {
                if (profile) { profile.researches++; profile.lmrResearches++ }
                score = -negamax(board, childDepth, -childAlpha - 1, -childAlpha, -color, childHash, deadline, 1)
            }
            if (score > childAlpha && score < childBeta) {
                if (profile) { profile.researches++; profile.pvsResearches++ }
                score = -negamax(
                    board,
                    childDepth,
                    -childBeta,
                    -childAlpha,
                    -color,
                    childHash,
                    deadline,
                    1,
                    null
                )
            }
        }
        if (resumed) score = checkCycleScore(score, repeatCost)
        else if (score !== 0 && Math.abs(score) < MATE_THRESHOLD) score -= repeatCost
        undoMoveSafe(board, undo)
        if (searchTimedOut) break
        if (board.reviewScores) board.reviewScores.set(move, score)
        if (allowDebug) {
            edge.score = score
            trace.stack.pop()
        }
        if (!bestMove || score > bestScore) {
            bestScore = score
            bestMove = move
            if (tuning.fullPv) saveVariation(0, move)
        }

        alpha = Math.max(alpha, score)
        if (alpha >= beta) break
    }
    moves.length = 0
    return { bestMove, bestScore, completed: !searchTimedOut }
}
function hasAttackingMaterial(board, red) {
    const offset = red ? 0 : 7
    let count = 0
    for (const row of board) for (const piece of row) {
        const kind = piece - offset
        if ((kind === 1 || kind === 2 || kind === 6) && ++count >= 2) return true
    }
    return false
}

function negamax(board, depth, alpha, beta, color, hash, deadline, ply = 0, pvMove = null, allowNull = true) {
    if (tuning.fullPv) pvLengths[ply] = 0
    if (verifyState) verifyNode(board, hash, color > 0)
    if (ply >= MAX_PLY) return quiescence(board, alpha, beta, color, hash, deadline, ply, 0, 0)
    nodeCount++
    if (!board.attackingPieces) return scoreWithoutAttackers(board, color > 0, ply)
    if (nodeCount % 128 === 0 && Date.now() >= deadline) {
        searchTimedOut = true
        return color * evaluateBoard(board)
    }
    if (searchTimedOut) return color * evaluateBoard(board)
    let position
    if (allowDebug) {
        trace.nodes++
        trace.maxDepth = Math.max(trace.maxDepth, ply);
        position = new PositionNode()
        trace.stack.at(-1).child = position
        position.depth = depth
        position.ply = ply
        position.alpha = alpha
        position.beta = beta
    }

    // if (Date.now() >= deadline) return quiescence(board, alpha, beta, color, hash, deadline, ply)

    if (depth <= 0) {
        return quiescence(board, alpha, beta, color, hash, deadline, ply)
    }

    const evadingCheck = isKingInCheck(board, color > 0, evasionFilter)
    const repetitionStart = repetitionHits
    const repeated = searchRepetition(hash, ply, evadingCheck)
    if (repeated !== null) return repeated
    // These path-dependent entries can order moves but cannot supply bounds.
    const checkPath = board.checks && (evadingCheck ?
        (ply === 1 && board.checks.beforeHash !== undefined) || (ply >= repetitionFloor + 3 &&
            !checkedAt[ply-3] && checkedAt[ply-2] && !checkedAt[ply-1]) :
        ply < CHECK_EXTENSION_LIMIT && ply >= repetitionFloor + 2 && checkedAt[ply-1] && !checkedAt[ply-2])
    const index = ttIndex(hash)
    if (profile) profile.ttProbes++
    const probeStart = profile ? performance.now() : 0
    const entry = probeTT(index, hash, board)
    if (profile) profile.ttMs += performance.now() - probeStart
    let ttMove = null

    if (entry?.hash === hash) {
        if (profile) profile.ttHits++
        ttMove = entry.move
        if (allowDebug) {
            trace.ttHits++
            position.ttMove = cloneMove(ttMove)
            const visitCount = hashVisitTable.get(hash.toString()) || 0
            if (visitCount > 5) {
                trace.repetitionHits.set(hash.toString(), visitCount)
            }
            // ⚠️ MOVE LEGALITY CHECK
            if (entry.move && !isMoveLegal(board, entry.move, color > 0)) {
                trace.ttBadMove++
            }

            // depth conflict check
            if (entry.depth < depth - 2) {
                trace.ttDepthConflict++
            }
        }
        if (!checkPath && !cyclingAt[ply] && entry.depth >= depth && !(board.reviewReplies && ply === 1)) {
            let entryScore = entry.score
            if (entryScore >= MATE_THRESHOLD) entryScore -= ply
            else if (entryScore <= -MATE_THRESHOLD) entryScore += ply
            if (allowDebug) {
                if (entry.flag === "LOWER") trace.lower++;

                if (entry.flag === "UPPER") trace.upper++;

                if (entry.flag === "EXACT") trace.exact++;
            }
            if (entry.flag === 'EXACT') {
                if (profile) profile.ttCutoffs++
                return entryScore
            }
            if (entry.flag === 'LOWER') alpha = Math.max(alpha, entryScore)
            if (entry.flag === 'UPPER') beta = Math.min(beta, entryScore)

            if (alpha >= beta) {
                if (profile) profile.ttCutoffs++
                if (allowDebug) {
                    trace.ttBoundCut++;
                }
                return alpha
            }
        }
    }

    // Test a pass only on a non-PV branch with mobile material and a legal pawn push.
    if (tuning.nullMove && allowNull && !allowDebug && !evadingCheck && depth >= 3 &&
        beta === alpha + 1 && Math.abs(beta) < MATE_THRESHOLD &&
        hasSafePawnPush(board, color > 0) && hasAttackingMaterial(board, color > 0) &&
        color * evaluateBoard(board, hash) >= beta) {
        const reduced = depth - 3 - Math.floor(depth / 4)
        const previousFloor = repetitionFloor
        repetitionFloor = ply + 1
        if (board.checks) board.checks.quiet[ply+1] = board.checks.quiet[ply]
        const passed = -negamax(board, reduced, -beta, 1-beta, -color,
            hash ^ zobristTurn, deadline, ply + 1, null, false)
        repetitionFloor = previousFloor
        if (searchTimedOut) return 0
        if (passed >= beta && (depth < 6 ||
            negamax(board, reduced, beta-1, beta, color, hash, deadline, ply, null, false) >= beta)) return beta
    }
    let moves = generatePseudoMoves(board, color > 0, false, evadingCheck ? evasionFilter : null)


    if (ttMove) {
        const sourcePiece = board[ttMove.fy]?.[ttMove.fx] || 0
        const targetPiece = board[ttMove.ty]?.[ttMove.tx] || 0
        if (!isPieceOfSide(sourcePiece, color > 0) || isPieceOfSide(targetPiece, color > 0)) {
            ttMove = null
        }
    }
    if (tuning.fullPv) pvMove = lastPv[ply]?.hash === hash ? lastPv[ply].move : null
    const lazy = tuning.lazyOrder && moves.length >= 16
    orderMoves(moves, board, ttMove, ply, pvMove, undefined, lazy)

    let bestScore = -INF
    let bestMove = null
    const alphaOrig = alpha
    let allowMoves = 0
    if (profile) profile.expandedNodes++
    for (let i = 0; i < moves.length; i++) {

        if (lazy) {
            const start = profile ? performance.now() : 0
            let best = i
            for (let j = i + 1; j < moves.length; j++)
                if (moves[j].orderScore > moves[best].orderScore) best = j
            const choice = moves[best]
            // Preserve generation order for ties, including at reduced-depth nodes.
            for (let j = best; j > i; j--) moves[j] = moves[j-1]
            moves[i] = choice
            if (profile) profile.sortMs += performance.now() - start
        }
        const move = moves[i]
        let edge
        if (allowDebug) {
            edge = new MoveEdge(move)

            edge.index = i

            position.edges.push(edge)
            trace.stack.push(edge)
        }
        const isQuiet = move.capture === 0

        // ======================
        // LMR（Late Move Reduction）
        // ======================
        let reduction = 0
        if (useLmr && !(board.reviewReplies && ply === 1) && !evadingCheck && depth >= 3 && allowMoves >= 4 && isQuiet && !moveEqual(move, ttMove) && !moveEqual(move, pvMove)) {
            reduction = 1
            if (tuning.historyLmr && depth >= 3 && allowMoves >= 6 && move.orderScore < 64) {
                reduction = depth >= 5 && allowMoves >= 12 ? 3 : 2
            }
        }

        const undo = makeMoveSafe(board, move)

        if (isKingInCheck(board, color > 0)) {
            undoMoveSafe(board, undo)
            continue
        }
        const givesCheck = isKingInCheck(board, -color > 0)
        if (givesCheck || (reduction && horseAttacksPalace(board, move)) || (tuning.historyLmr && move.orderScore >= 390000)) reduction = 0
        if (reduction && protectQuiet(board, move)) reduction--
        if (board.checks) trackCheckPath(board.checks, ply, move)
        const extension = givesCheck && ply < CHECK_EXTENSION_LIMIT &&
            !returningCheck(board, move, ply, color < 0) ? 1 : 0
        allowMoves++
        const childHash = updateZobristMake(
            hash,
            undo.fx, undo.fy, undo.tx, undo.ty,
            undo.piece,
            undo.capture
        )

        let score
        // score = -negamax(
        //     board,
        //     depth - 1,
        //     -beta,
        //     -alpha,
        //     -color,
        //     childHash,
        //     deadline,
        //     ply + 1,
        //     move
        // )
        // ======================
        // PVS
        // ======================
        if (evadingCheck && isQuiet && !givesCheck && closesCheckLoop(board.checks, ply, childHash)) {
            score = -checkCycleScore(negamax(board, depth - 1, -beta, Math.min(INF, -alpha + CHECK_LOOP_COST),
                -color, childHash, deadline, ply + 1, move), CHECK_LOOP_COST)
        } else if (!usePvs || allowMoves === 1) {
            score = -negamax(
                board,
                depth - 1 + extension,
                -beta,
                -alpha,
                -color,
                childHash,
                deadline,
                ply + 1,
                move
            )
        } else {

            if (profile) {
                if (reduction) profile.lmrTrials++
                if (beta - alpha > 1) profile.pvsTrials++
            }
            // null-window search
            score = -negamax(
                board,
                depth - 1 + extension - reduction,
                -alpha - 1,
                -alpha,
                -color,
                childHash,
                deadline,
                ply + 1,
                null
            )

            // Verify a reduced-depth cutoff before trusting its lower bound.
            if (reduction && score > alpha) {
                if (profile) { profile.researches++; profile.lmrResearches++ }
                score = -negamax(board, depth - 1 + extension, -alpha - 1, -alpha,
                    -color, childHash, deadline, ply + 1)
            }
            // fail-high re-search
            if (score > alpha && score < beta) {
                if (profile) { profile.researches++; profile.pvsResearches++ }
                score = -negamax(
                    board,
                    depth - 1 + extension,
                    -beta,
                    -alpha,
                    -color,
                    childHash,
                    deadline,
                    ply + 1,
                    null
                )
            }
        }
        if (allowDebug) {
            edge.move = cloneMove(move)
            edge.moveName = moveToString(move)
            trace.stack.pop()
        }
        undoMoveSafe(board, undo)

        if (searchTimedOut) break
        if (score === -INF) { allowMoves--; continue }
        if (!bestMove || score > bestScore) {
            bestScore = score
            bestMove = move
            if (tuning.fullPv && beta - alpha > 1) saveVariation(ply, move)
        }

        alpha = Math.max(alpha, score)

        if (alpha >= beta) {
            if (allowDebug) {
                if (moveEqual(move, ttMove)) {
                    trace.cutofftt++
                } else if (move.capture !== 0) {
                    trace.cutoffcapture++
                } else {
                    const killers = killerMoves[ply]

                    if (moveEqual(move, killers?.[0]) ||
                        moveEqual(move, killers?.[1])) {

                        trace.cutoffkiller++

                    } else {

                        const h = historyTable[historyIndex(move.fx, move.fy, move.tx, move.ty)]

                        if (h > 0)
                            trace.history++
                        else
                            trace.cutoffother++
                    }
                }
            }
            if (allowDebug) {
                trace.betaCut++
            }
            if (profile) { profile.betaCutoffs++; if (allowMoves === 1) profile.firstCutoffs++ }
            rememberCutoffMove(move, depth, ply)


            break
        }
    }
    if (allowMoves === 0) {
        return -MATE_SCORE + ply
    }
    if (!searchTimedOut && !checkPath && !cyclingAt[ply] && repetitionStart === repetitionHits) {
        let flag = 'EXACT'
        if (bestScore <= alphaOrig) flag = 'UPPER'
        else if (bestScore >= beta) flag = 'LOWER'

        let storeScore = bestScore
        if (storeScore >= MATE_THRESHOLD) storeScore += ply
        else if (storeScore <= -MATE_THRESHOLD) storeScore -= ply

        storeTT(index, hash, depth, storeScore, flag, bestMove)
    }
    if (allowDebug && moveEqual(bestMove, ttMove)) {
        trace.ttBestMove++
    }
    return bestScore
    // ======================
    // TT STORE
    // ======================

}
export const INITIAL_RED_BOTTOM_BOARD = Object.freeze([
    [8, 9, 10, 11, 12, 11, 10, 9, 8],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 13, 0, 0, 0, 0, 0, 13, 0],
    [14, 0, 14, 0, 14, 0, 14, 0, 14],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [7, 0, 7, 0, 7, 0, 7, 0, 7],
    [0, 6, 0, 0, 0, 0, 0, 6, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 2, 3, 4, 5, 4, 3, 2, 1],
])

// Coordinates are file/rank from the upper left. Match complete positions so
// a deviation (including an early capture or check) immediately returns to search.
const openingBook = new Map()
for (const line of openingLines) {
    for (const firstRed of [true, false]) {
        for (const mirror of [false, true]) {
            const board = INITIAL_RED_BOTTOM_BOARD.map(row => [...row])
            let red = firstRed
            for (const token of line.split(' ')) {
                let [fx, fy, tx, ty] = Array.from(token, Number)
                if (mirror) { fx = 8 - fx; tx = 8 - tx }
                if (!firstRed) { fy = 9 - fy; ty = 9 - ty }
                const key = calcFullZobrist(board, red)
                if (!openingBook.has(key)) openingBook.set(key, createMove(board, fx, fy, tx, ty))
                board[ty][tx] = board[fy][fx]
                board[fy][fx] = 0
                red = !red
            }
        }
    }
}

function chooseStaticFallback(board, redTurn, moves) {
    let best = null
    let bestScore = -INF

    for (const move of moves) {
        const undo = makeMoveSafe(board, move)
        const score = -staticSideScore(board, !redTurn, 1)
        undoMoveSafe(board, undo)

        if (score > bestScore) {
            bestScore = score
            best = cloneMove(move)
        }
    }

    if (!best) return null
    best.score = bestScore === 0 ? 0 : bestScore
    best.finalindex = nodeCount
    best.depth = 0
    return best
}

// Count both armies once per search. Explicit caller limits still take precedence.
function phaseDepthLimit(board, normalLimit) {
    let majorPieces = 0
    for (const row of board) {
        for (const piece of row) {
            const kind = piece > 7 ? piece - 7 : piece
            if (kind === PIECE.RED_ROOK || kind === PIECE.RED_HORSE || kind === PIECE.RED_CANNON) {
                if (++majorPieces >= 6) return normalLimit
            }
        }
    }
    return SEARCH_DEPTH_LIMIT
}

function runSearch(rootBoard, redTurn, options) {
    assertBoard(rootBoard)
    allowDebug = Boolean(options.debug)
    trace = allowDebug ? new SearchTrace() : null
    const board = copyBoard(rootBoard)
    initKingPos(board)
    if (!board.attackingPieces) return null
    const maxDepth = Math.max(1, Math.min(options.maxDepth ?? phaseDepthLimit(rootBoard, MAX_DEPTH), SEARCH_DEPTH_LIMIT))
    const timeLimit = Math.max(50, options.timeLimit ?? TIME_LIMIT)
    const started = Date.now()
    const hardDeadline = started + timeLimit
    const canExtend = options.softTimeLimit > 0 && options.softTimeLimit < timeLimit
    let deadline = canExtend ? started + options.softTimeLimit : hardDeadline
    const rootHash = calcFullZobrist(board, redTurn)

    const visits = new Map()
    for (const hash of options.history ?? []) visits.set(hash, (visits.get(hash) || 0) + 1)
    resetSearchState(maxDepth)
    pathHashes[0] = rootHash
    const checks = checkingHistory(board, redTurn, options.reversible)

    const openingMove = options.book !== false && openingBook.get(rootHash)
    if (openingMove && checks?.check !== moveKey(openingMove.fx, openingMove.fy, openingMove.tx, openingMove.ty) &&
        allowedRootMove(openingMove, options.banned)) {
        const undo = makeMoveSafe(board, openingMove)
        const score = positionScore(board, !redTurn) * (redTurn ? 1 : -1)
        undoMoveSafe(board, undo)
        return { ...openingMove, score, finalindex: 0, depth: 0, book: true }
    }

    lastPv = []
    const checked = isKingInCheck(board, redTurn, evasionFilter)
    checkedAt[0] = Number(checked)
    const sparse = phaseDepthLimit(rootBoard, 0) === SEARCH_DEPTH_LIMIT
    board.endgameQuiet = sparse && options.endgameQuiet !== false
    if (canExtend && (checked || sparse)) deadline = hardDeadline
    let rootMoves = generateLegalMoves(board, redTurn, false, checked ? evasionFilter : null).filter(move => allowedRootMove(move, options.banned))
    // Assess alternatives before splitting the legal list between workers.
    if (rootMoves.length > 1 && checks) {
        board.checks = { moves: Array(MAX_PLY + 2), quiet: new Uint8Array(MAX_PLY + 2) }
        board.checks.quiet[0] = options.reversible.moves.length
        if (checks.beforeCheck) board.checks.beforeHash = calcFullZobrist(checks.beforeCheck, redTurn)
        else board.checks.resumedMove = rootMoves.find(m => moveKey(m.fx, m.fy, m.tx, m.ty) === checks.check)
    }
    if (options.rootHalf !== undefined && rootMoves.length > 1) {
        rootMoves = rootMoves.filter((_, i) => i % 2 === options.rootHalf)
    }
    if (!rootMoves.length) return null
    const reviewBudget = sparse && !allowDebug && options.exchangeReview !== false &&
        canExtend && timeLimit >= 3000 && rootMoves.some(m => m.capture && getVal(m.capture) >= 150) &&
        rootMoves.some(m => !m.capture) ? Math.floor(timeLimit / 4) : 0
    if (reviewBudget) board.reviewScores = new Map()
    let alternative = null
    let finalBestMove = null
    let finalBestScore = -INF
    let completedDepth = 0
    const color = redTurn ? 1 : -1
    for (let depth = 1; depth <= maxDepth; depth++) {
        if (Date.now() >= deadline) break
        searchTimedOut = false
        let position
        if (allowDebug) {
            position = new PositionNode()
            position.depth = depth
            trace.root.edges.push(position)
        }
        const layerStart = profile || reviewBudget ? performance.now() : 0
        const layerQNodes = profile?.qnodes ?? 0
        const layerRetries = profile?.retries ?? 0
        const layerNodes = nodeCount
        const layerResearches = profile?.researches ?? 0
        let radius = tuning.aspiration && depth >= 5 ? 64 : INF * 2
        let iteration
        let exact = false
        do {
            const alpha = Math.max(-INF, finalBestScore - radius)
            const beta = Math.min(INF, finalBestScore + radius)
            const layerDeadline = alternative ? Math.min(deadline, hardDeadline - reviewBudget) : deadline
            iteration = searchRoot(board, depth, alpha, beta, color, rootHash, layerDeadline, position, finalBestMove, visits, rootMoves)
            exact = iteration.completed && !!iteration.bestMove && iteration.bestScore > alpha && iteration.bestScore < beta
            if (exact || !iteration.completed || !iteration.bestMove) break
            if (profile) profile.retries++
            radius = Math.min(INF * 2, radius * 4)
        } while (Date.now() < deadline)
        if (verifyState) verifyNode(board, rootHash, redTurn)
        const { bestMove, bestScore, completed } = iteration
        if (!exact || !completed || !bestMove || searchTimedOut) break
        if (tuning.fullPv) lastPv = completedVariation(board, rootHash, depth, redTurn)
        if (profile) profile.iterations.push({ depth, nodes: nodeCount - layerNodes,
            qnodes: profile.qnodes - layerQNodes, windowRetries: profile.retries - layerRetries,
            ms: performance.now() - layerStart, researches: profile.researches - layerResearches })
        if (canExtend && depth >= 5 && (Math.abs(bestScore - finalBestScore) >= 80 ||
            !moveEqual(bestMove, finalBestMove))) deadline = hardDeadline
        finalBestScore = bestScore
        finalBestMove = bestMove
        if (reviewBudget && depth >= 5) {
            // Non-PV scores can be bounds. Only use them to nominate a challenger.
            alternative = null
            let highest = -INF
            for (const m of rootMoves) {
                const exchange = bestMove.capture || m.capture
                if (!!bestMove.capture === !!m.capture || getVal(exchange) < 150) continue
                const estimate = board.reviewScores.get(m)
                if (estimate >= bestScore - 100 && estimate > highest) {
                    highest = estimate
                    alternative = m
                }
            }
        }
        if (allowDebug) {
            position.depth = depth
            position.bestScore = bestScore
            position.bestMove = cloneMove(bestMove)
            position.bestMoveName = moveToString(bestMove)
        }
        options.onIteration?.(options.rootHalf === undefined ? { score: bestScore, depth } :
            { score: bestScore, depth, move: { ...bestMove, depth, score: bestScore, finalindex: nodeCount } })
        completedDepth = depth
        if (Math.abs(bestScore) >= MATE_THRESHOLD) break
        if (alternative && depth < maxDepth &&
            (performance.now() - layerStart) * 2 >= hardDeadline - Date.now()) break
    }
    if (allowDebug) trace.stack.pop()
    if (!finalBestMove || !isMoveLegal(board, finalBestMove, redTurn)) return chooseStaticFallback(board, redTurn, rootMoves)

    if (alternative && completedDepth < maxDepth && Math.abs(finalBestScore) < MATE_THRESHOLD &&
        Date.now() < hardDeadline) {
        const incumbent = finalBestMove
        board.reviewReplies = true
        searchTimedOut = false
        for (let depth = completedDepth; depth <= completedDepth + 1; depth++) {
            let winner = null
            let finished = 0
            for (const candidate of [incumbent, alternative]) {
                const result = searchRoot(board, depth, -INF, INF, color, rootHash, hardDeadline,
                    null, candidate, visits, [candidate])
                if (!result.completed || !result.bestMove) break
                finished++
                if (!winner || result.bestScore > winner.score) winner = {
                    move: candidate, score: result.bestScore,
                    pv: tuning.fullPv ? completedVariation(board, rootHash, depth, redTurn) : [],
                }
            }
            if (finished !== 2) break
            finalBestMove = winner.move
            finalBestScore = winner.score
            lastPv = winner.pv
            // Keep the displayed all-move depth separate from the two-line review.
            finalBestMove.reviewDepth = depth
        }
        if (profile) profile.exchangeReview = { depth: finalBestMove.reviewDepth,
            completed: !!finalBestMove.reviewDepth, changed: finalBestMove !== incumbent }
    }

    finalBestMove.score = finalBestScore === 0 ? 0 : finalBestScore
    finalBestMove.finalindex = nodeCount
    finalBestMove.depth = completedDepth
    if (tuning.fullPv) finalBestMove.pv = lastPv.map(entry => entry.move)
    return finalBestMove
}


// All candidate sources use the side-to-move score. Only the display flips Black's sign.
export function compareCandidateScores(a, b) {
    return b.score - a.score || Number(!!b.solved) - Number(!!a.solved) || b.depth - a.depth
}

// Score candidate replies from the current player's perspective.
export function rankMoves(position, redTurn, timeLimit = 200, banned = []) {
    const board = copyBoard(position)
    initKingPos(board)
    if (!redKingPos || !blackKingPos || !board.attackingPieces) return []
    const maxDepth = phaseDepthLimit(position, 12)
    resetSearchState(maxDepth)
    const hash = calcFullZobrist(board, redTurn)
    pathHashes[0] = hash
    const color = redTurn ? 1 : -1
    const deadline = Date.now() + timeLimit
    const checked = isKingInCheck(board, redTurn, evasionFilter)
    const entries = generateLegalMoves(board, redTurn, false, checked ? evasionFilter : null).filter(move => allowedRootMove(move, banned)).map(move => {
        const undo = makeMoveSafe(board, move)
        const won = move.capture === PIECE.RED_KING || move.capture === PIECE.BLACK_KING || !hasLegalMove(board, !redTurn)
        const terminal = won || !board.attackingPieces
        const palaceThreat = horseAttacksPalace(board, move)
        const score = won ? MATE_SCORE - 1 : terminal ? 0 : color * evaluateBoard(board)
        undoMoveSafe(board, undo)
        return { move, name: moveToString(move), score, depth: 1, won, terminal, palaceThreat }
    })
    // Cover the whole board first. Spend the remaining time comparing a small
    // set of leaders at the same depth; an interrupted round publishes nothing.
    function scoreAt(entry, depth, end) {
        const undo = makeMoveSafe(board, entry.move)
        const childHash = updateZobristMake(hash, undo.fx, undo.fy, undo.tx, undo.ty, undo.piece, undo.capture)
        try {
            const childDepth = depth - 1 + (entry.palaceThreat ? 2 : 0)
            return -negamax(board, childDepth, -INF, INF, -color, childHash, end, 1)
        } finally {
            undoMoveSafe(board, undo)
        }
    }
    function deepen(group, depth, end) {
        const scores = []
        for (const entry of group) {
            if (Date.now() >= end) return false
            const score = entry.terminal ? entry.score : scoreAt(entry, depth, end)
            if (searchTimedOut) return false
            scores.push(score)
        }
        group.forEach((entry, i) => {
            if (entry.terminal) return
            entry.score = scores[i]
            entry.depth = depth
        })
        group.sort(compareCandidateScores)
        return true
    }
    entries.sort(compareCandidateScores)
    if (entries.length && !entries[0].won) {
        const broadDeadline = deadline - Math.floor(timeLimit * 0.75)
        let depth = 2
        while (depth <= maxDepth && deepen(entries, depth, broadDeadline)) depth++
        searchTimedOut = false
        const leaders = entries.filter((entry, i) => i < 4 || entry.palaceThreat)
        while (depth <= maxDepth && deepen(leaders, depth, deadline)) depth++
        // Deepening mutates only the shortlisted entries. Re-rank the entire
        // legal set, including moves that can now outrank the former leaders.
        entries.sort(compareCandidateScores)
    }
    return entries.map(({ name, score, depth, move }) => ({ name, score, depth,
        from: { col: move.fx, row: move.fy }, to: { col: move.tx, row: move.ty } }))
}

export function positionScore(position, redTurn) {
    const board = copyBoard(position)
    initKingPos(board)
    if (!redKingPos) return -MATE_SCORE
    if (!blackKingPos) return MATE_SCORE
    const color = redTurn ? 1 : -1
    if (!board.attackingPieces) return hasLegalMove(board, redTurn) ? 0 : -color * MATE_SCORE
    const hash = calcFullZobrist(board, redTurn)
    const deadline = Date.now() + 20
    let score = evaluateBoard(board)
    // Retain the last fully evaluated exchange sequence on slower devices.
    for (const limit of [2, 4, QUIESCENCE_MAX_PLY]) {
        pathHashes[0] = hash
        searchTimedOut = false
        nodeCount = 0
        const result = quiescence(board, -INF, INF, color, hash, deadline, 0, 0, limit)
        if (searchTimedOut) break
        score = color * result
        if (Date.now() >= deadline || nodeCount === 1) break
    }
    return score === 0 ? 0 : score
}

// Score the position left by an actual move, including the opponent's quiet threats.
export function playedPositionScore(board, redTurn, timeLimit = 400) {
    initKingPos(board)
    if (!redKingPos) return -MATE_SCORE
    if (!blackKingPos) return MATE_SCORE
    const result = chineseChessAI(board, redTurn, { maxDepth: phaseDepthLimit(board, 12), timeLimit, book: false, lmr: false })
    if (!result) {
        const terminal = copyBoard(board)
        if (!hasLegalMove(terminal, redTurn)) return redTurn ? -MATE_SCORE : MATE_SCORE
        return 0
    }
    if (!result.depth) return positionScore(board, redTurn)
    return result.score === 0 || redTurn ? result.score : -result.score
}

export function forcedWinDistance(score) {
    return Math.abs(score) >= MATE_THRESHOLD ? MATE_SCORE - Math.abs(score) : null
}

// One synchronous position inspection. No mutable search board or king
// coordinates are retained across an asynchronous hint's scheduling slices.
export function inspectHintPosition(position, red) {
    const board = copyBoard(position)
    initKingPos(board)
    if (!redKingPos || !blackKingPos) return { moves: [], score: 0, checked: true, attackers: 0 }
    const checked = isKingInCheck(board, red, evasionFilter)
    const moves = generateLegalMoves(board, red, false, checked ? evasionFilter : null)
    const priority = m => m.capture ? 16 * getVal(m.capture) - getVal(m.piece) : 0
    moves.sort((a, b) => priority(b) - priority(a))
    return { moves, checked, attackers: board.attackingPieces,
        score: (red ? 1 : -1) * evaluateBoard(board) }
}

export { MATE_SCORE, QUIESCENCE_MAX_PLY, updateZobristMake }

let sliderReference
function verifyNode(board, hash, redTurn) {
    if (board.lines) {
        sliderReference ??= createPositionState()
        const full = buildPositionState(board, sliderReference)
        const incremental = buildPositionState(board, evaluationState, true, board.lines)
        for (const key of ['attacks', 'cheapest', 'screened', 'mobility', 'cannonTargets']) {
            for (let i = 0; i < full[key].length; i++) {
                if (full[key][i] !== incremental[key][i])
                    throw new Error('Inconsistent incremental ' + key + ' at ' + i)
            }
        }
    }
    let attackingPieces = 0
    for (let y = 0; y < ROWS; y++) {
        let red = 0, black = 0
        for (let x = 0; x < COLS; x++) {
            const piece = board[y][x]
            if (isAttackingPiece(piece)) attackingPieces++
            if (piece !== board.cells[y*COLS+x]) throw new Error('Inconsistent evaluation board')
            if (piece && piece < 8) red |= 1 << x
            if (piece >= 8) black |= 1 << x
        }
        if (board.occupied[y] !== red || board.occupied[y+ROWS] !== black)
            throw new Error('Inconsistent occupied squares')
    }
    if (attackingPieces !== board.attackingPieces) throw new Error('Inconsistent attacking piece count')
    if (tuning.fastEvaluation) {
        const full = buildPositionState(board, evaluationState)
        if (full.material + full.pst !== baseScore) throw new Error('Inconsistent incremental evaluation')
    }
    if (calcFullZobrist(board, redTurn) !== hash) throw new Error('Inconsistent position hash')
    if (board[redKingPos.y][redKingPos.x] !== PIECE.RED_KING ||
        board[blackKingPos.y][blackKingPos.x] !== PIECE.BLACK_KING) throw new Error('Inconsistent king squares')
}

function chineseChessAI(board, redTurn, options = {}) {
    const start = performance.now()
    // TT entries are already generation-scoped. Do not carry static evaluation
    // hits from an earlier diagram into a timed blind test either.
    if (options.blindTest) options = { ...options, book: false, endgameHint: undefined }
    // Deep-search ordering and reductions are calibrated for the formal move budget.
    const longSearch = (options.timeLimit ?? TIME_LIMIT) >= 3000
    tuning = { ...defaults, fullPv: longSearch, historyLmr: longSearch, nullMove: longSearch, ...options }
    verifyState = options.verifyState === true
    if (options.profile || options.blindTest) evalKeys.fill(undefined)
    useSee = options.see === true
    dangerEnabled = options.danger !== false
    if (!dangerEnabled) evalKeys.fill(undefined)
    usePvs = options.pvs !== false
    useLmr = usePvs && options.lmr !== false
    profile = options.profile ? { qLists: 0, qSortedLists: 0, qCutoffs: 0, qFirstCutoffs: 0, qUnvisited: 0, qDeltaSkipped: 0, qIllegal: 0, qIllegalEvasions: 0, qCheckMs: 0, qGenMs: 0, qGenerated: 0, qSearched: 0, lmrTrials: 0, lmrResearches: 0, pvsTrials: 0, pvsResearches: 0, evalHits: 0, evalBuildMs: 0, evalTacticsMs: 0, iterations: [], researches: 0, qnodes: 0, ttHits: 0, ttCutoffs: 0, betaCutoffs: 0,
        retries: 0, expandedNodes: 0, ttMs: 0, ttProbes: 0, firstCutoffs: 0, sortMs: 0, evalCalls: 0, evalMs: 0, moveGenMs: 0, seeCalls: 0, seeMs: 0 } : null
    try {
        const result = runSearch(board, redTurn, options)
        if (result) { result.from = [result.fx, result.fy]; result.to = [result.tx, result.ty] }
        if (profile && result) {
            const elapsedMs = performance.now() - start
            result.stats = { ...profile, mainNodes: Math.max(0,result.finalindex-profile.qnodes), nodes: result.finalindex, depth: result.depth, elapsedMs,
                nps: Math.round(result.finalindex * 1000 / Math.max(elapsedMs, 0.01)) }
        }
        return result
    } finally {
        if (!dangerEnabled) evalKeys.fill(undefined)
        tuning = defaults
        verifyState = false
        lastPv = []
        useSee = false
        dangerEnabled = true
        profile = null
        usePvs = useLmr = true
    }
}

export { chineseChessAI, moveToString, calcFullZobrist as positionHash }
