import { squareValues } from './evaluate.js'
import { getVal } from './utils.js'

const dirs = [[1,0],[-1,0],[0,1],[0,-1]]
const diagonal = [[1,1],[1,-1],[-1,1],[-1,-1]]
const horses = [[1,2],[-1,2],[1,-2],[-1,-2],[2,1],[2,-1],[-2,1],[-2,-1]]
const inside = (x,y) => x >= 0 && x < 9 && y >= 0 && y < 10
const kindOf = p => p > 7 ? p - 7 : p
const sideOf = p => p > 7 ? 1 : 0
const phaseWeight = [0,2,1,0,0,0,1,0]
const values = Array.from({length: 15}, (_, p) => getVal(p))

// Fixed board geometry is shared; blockers and ownership are read from the current position.
const rays = Array.from({length: 90}, (_, sq) => dirs.map(([dx,dy]) => {
    const line = []
    for (let x = sq % 9 + dx, y = Math.floor(sq / 9) + dy; inside(x,y); x += dx, y += dy)
        line.push(y * 9 + x)
    return line
}))
export const steps = Array.from({length: 15}, (_, p) => Array.from({length: 90}, (_, sq) => {
    const kind = kindOf(p), red = p <= 7, x = sq % 9, y = Math.floor(sq / 9)
    const crossed = red ? y < 5 : y > 4
    let offsets
    switch (kind) {
        case 2: offsets = horses; break
        case 3: offsets = diagonal.map(([dx,dy]) => [2*dx,2*dy]); break
        case 4: offsets = diagonal; break
        case 5: offsets = dirs; break
        case 7: offsets = [[0,red ? -1 : 1], ...(crossed ? [[1,0],[-1,0]] : [])]; break
        default: return []
    }
    const result = []
    for (const [dx,dy] of offsets) {
        const tx = x + dx, ty = y + dy
        if (!inside(tx,ty)) continue
        if (kind === 3 && (red ? ty < 5 : ty > 4)) continue
        if ((kind === 4 || kind === 5) && (tx < 3 || tx > 5 || (red ? ty < 7 : ty > 2))) continue
        const block = kind === 2 || kind === 3 ? sq + Math.trunc(dy/2)*9 + Math.trunc(dx/2) : -1
        result.push({to: ty*9+tx, block})
    }
    return result
}))

// Each occupancy pattern describes all possible rook/cannon rays on one line.
// Each working board owns the occupancy masks for its 10 ranks and 9 files.
// A capture changes the destination piece but preserves its occupancy bit.
function buildLineTable(length) {
    const size = (1 << length) * length
    const rook = new Uint16Array(size), screened = new Uint16Array(size)
    const positive = new Int8Array(size).fill(-1), negative = new Int8Array(size).fill(-1)
    const firstPositive = new Int8Array(size).fill(-1), firstNegative = new Int8Array(size).fill(-1)
    const quiet = new Uint8Array(size)
    for (let mask = 0; mask < 1 << length; mask++) {
        for (let from = 0; from < length; from++) {
            const entry = mask * length + from
            for (const direction of [-1, 1]) {
                let hasScreen = false
                for (let to = from + direction; to >= 0 && to < length; to += direction) {
                    const bit = 1 << to
                    if (!hasScreen) {
                        rook[entry] |= bit
                        if (mask & bit) {
                            hasScreen = true
                            const first = direction > 0 ? firstPositive : firstNegative
                            first[entry] = to
                        }
                        else quiet[entry]++
                    } else if (mask & bit) {
                        const targets = direction > 0 ? positive : negative
                        targets[entry] = to
                        break
                    } else {
                        screened[entry] |= bit
                    }
                }
            }
        }
    }
    return { rook, screened, positive, negative, firstPositive, firstNegative, quiet }
}

export const rankTable = buildLineTable(9)
export const fileTable = buildLineTable(10)

export function createSliderLines(cells) {
    const occupancy = new Uint16Array(19)
    for (let sq = 0; sq < 90; sq++) {
        if (!cells[sq]) continue
        const x = sq % 9, y = Math.floor(sq / 9)
        occupancy[y] |= 1 << x
        occupancy[10+x] |= 1 << y
    }
    return occupancy
}

function addSliderLine(s, sq, side, cannon, table, entry, origin, stride, direction) {
    let mask = cannon ? table.screened[entry] : table.rook[entry]
    if (cannon) {
        while (mask) {
            const to = origin + stride * (31 - Math.clz32(mask & -mask))
            mask &= mask - 1
            s.screened[side*90+to] = 1
        }
    } else {
        while (mask) {
            const to = origin + stride * (31 - Math.clz32(mask & -mask))
            mask &= mask - 1
            mark(s, side, to, values[1])
        }
    }
    s.mobility[sq] += table.quiet[entry]
    for (let d = 0; d < 2; d++) {
        const target = cannon
            ? (d === 0 ? table.positive[entry] : table.negative[entry])
            : (d === 0 ? table.firstPositive[entry] : table.firstNegative[entry])
        if (target < 0) continue
        const to = origin + stride * target
        if (cannon) {
            mark(s, side, to, values[6])
            s.cannonTargets[sq*4+direction+d] = to
        }
        if (sideOf(s.board[to]) !== side) s.mobility[sq]++
    }
}

export function createPositionState() {
    const scratch = new Uint8Array(90)
    return { board: scratch, scratch, squares: new Uint8Array(90), kings: new Int8Array(2),
        attacks: new Uint8Array(180), cheapest: new Uint32Array(180), screened: new Uint8Array(180),
        mobility: new Uint8Array(90), cannonTargets: new Int8Array(360), risk: new Int16Array(90),
        count: 0, material: 0, pst: 0, phase: 0 }
}

function mark(s, side, to, value) {
    const i = side*90 + to
    s.attacks[i]++
    if (!s.cheapest[i] || value < s.cheapest[i]) s.cheapest[i] = value
}

export function buildPositionState(board, s, includeBase = true, lines = null) {
    s.count = s.material = s.pst = s.phase = 0
    s.kings.fill(-1)
    s.attacks.fill(0); s.cheapest.fill(0); s.screened.fill(0)
    s.mobility.fill(0); s.cannonTargets.fill(-1); s.risk.fill(0)
    const indexed = board.occupied
    // Indexed positions are private search copies. Evaluation only reads their cells.
    s.board = indexed ? board.cells : s.scratch
    for (let y = 0; y < 10; y++) {
        let mask = indexed ? indexed[y] | indexed[y+10] : 0x1ff
        while (mask) {
            const x = 31 - Math.clz32(mask & -mask)
            mask &= mask - 1
            const sq = y*9+x, p = board[y][x]
            if (!indexed) s.board[sq] = p
            if (!p) continue
            const sign = p <= 7 ? 1 : -1, kind = kindOf(p)
            s.squares[s.count++] = sq
            if (includeBase) {
                s.material += sign * values[p]
                s.pst += sign * (squareValues[p][y][x] - values[p])
            }
            s.phase += phaseWeight[kind]
            if (kind === 5) s.kings[sideOf(p)] = sq
        }
    }
    for (let i = 0; i < s.count; i++) {
        const sq = s.squares[i], p = s.board[sq], side = sideOf(p), kind = kindOf(p)
        if (lines && (kind === 1 || kind === 6)) {
            const x = sq % 9, y = Math.floor(sq / 9)
            addSliderLine(s, sq, side, kind === 6, rankTable, lines[y]*9+x, y*9, 1, 0)
            addSliderLine(s, sq, side, kind === 6, fileTable, lines[10+x]*10+y, x, 9, 2)
        } else if (kind === 1) {
            for (const ray of rays[sq]) {
                for (const to of ray) {
                    const target = s.board[to]
                    mark(s,side,to,values[p])
                    if (!target || sideOf(target) !== side) s.mobility[sq]++
                    if (target) break
                }
            }
        } else if (kind === 6) {
            for (let d = 0; d < 4; d++) {
                const ray = rays[sq][d]
                let i = 0
                while (i < ray.length && !s.board[ray[i]]) i++
                s.mobility[sq] += i
                for (i++; i < ray.length; i++) {
                    const to = ray[i], target = s.board[to]
                    if (!target) { s.screened[side*90+to] = 1; continue }
                    mark(s,side,to,values[p])
                    if (sideOf(target) !== side) s.mobility[sq]++
                    s.cannonTargets[sq*4+d] = to
                    break
                }
            }
        } else if (kind === 5) {
            const otherKing = s.kings[1-side]
            if (otherKing >= 0 && sq%9 === otherKing%9 && Math.abs(sq-otherKing) > 9) {
                const dy = otherKing > sq ? 9 : -9
                let to = sq + dy
                while (!s.board[to]) to += dy
                if (to === otherKing) mark(s,side,to,values[p])
            }
        }
        for (const {to,block} of steps[p][sq]) {
            if (block >= 0 && s.board[block]) continue
            mark(s,side,to,values[p])
            if (!s.board[to] || sideOf(s.board[to]) !== side) s.mobility[sq]++
        }
    }
    return s
}

function hasRetreat(s, sq, enemy) {
    for (const ray of rays[sq]) {
        for (const to of ray) {
            if (s.board[to]) break
            if (!s.attacks[enemy+to] && !s.screened[enemy+to]) return true
        }
    }
    return false
}

// Red-positive, geometric features. Only the move generator decides legality.
export function tacticalTerms(s, danger = true) {
    let total = 0
    const endgame = 16 - Math.min(16,s.phase)
    let redMinors = 0, blackMinors = 0, redGuards = 0, blackGuards = 0
    let redPawns = 0, blackPawns = 0, rooks = 0
    for (let i = 0; i < s.count; i++) {
        const sq = s.squares[i], p = s.board[sq], side = sideOf(p), kind = kindOf(p)
        const own = side*90, enemy = 90-own, defended = s.attacks[own+sq]
        const attacked = s.attacks[enemy+sq], value = values[p]
        let bonus = 0
        if (s.phase <= 2) {
            if (kind === 1) rooks++
            else if (kind === 2 || kind === 6) { if (side) blackMinors++; else redMinors++ }
            else if (kind === 3 || kind === 4) { if (side) blackGuards++; else redGuards++ }
            else if (kind === 7) { if (side) blackPawns++; else redPawns++ }
        }
        if (kind !== 5 && attacked) {
            const risk = (!defended ? value*.08 : 0) + (s.cheapest[enemy+sq] < value ? value*.06 : 0)
            s.risk[sq] = Math.round(risk)
            if (danger) bonus -= s.risk[sq]
        }
        if (kind === 6) {
            if (s.phase <= 2) {
                // Count palace exits the cannon would control after the general steps there.
                const king = s.kings[1-side]
                if (king >= 0) for (const {to} of steps[side ? 5 : 12][king]) {
                    if (s.board[to] || !s.screened[own+to]) continue
                    const step = sq%9 === to%9 ? 9*Math.sign(to-sq) :
                        Math.floor(sq/9) === Math.floor(to/9) ? Math.sign(to-sq) : 0
                    if (!step) continue
                    let screens = 0
                    for (let at = sq+step; at !== to; at += step)
                        if (at !== king && s.board[at]) screens++
                    if (screens === 1) bonus += 14
                }
            }
            for (let d = 0; d < 4; d++) {
                const to = s.cannonTargets[sq*4+d]
                if (to < 0 || sideOf(s.board[to]) === side) continue
                const target = kindOf(s.board[to])
                if (target === 1 || target === 2 || target === 6)
                    bonus += (target === 1 ? 18 : 10) * (s.attacks[enemy+to] ? 0.5 : 1)
            }
            if (attacked && !defended && !hasRetreat(s,sq,enemy)) bonus -= 12 + s.phase
        }
        if (kind === 5) {
            bonus -= Math.min(2,attacked)*18
            // An open adjacent file denies the opposing general a palace exit.
            const other = s.kings[1-side]
            if (s.phase <= 5 && other >= 0 && Math.abs(other%9 - sq%9) === 1) {
                const exit = other - other%9 + sq%9
                const stride = exit > sq ? 9 : -9
                let to = sq + stride
                while (to !== exit && !s.board[to]) to += stride
                if (to === exit && !s.board[exit]) bonus += 3 * endgame
            }
            for (const {to} of steps[p][sq]) {
                if (s.attacks[enemy+to] || s.screened[enemy+to]) bonus -= 5
                else if (!s.board[to]) bonus += endgame / 8
            }
        }
        if (kind === 7) {
            const advance = side === 0 ? 9-Math.floor(sq/9) : Math.floor(sq/9)
            const ahead = sq + (side === 0 ? -9 : 9)
            if (advance >= 5) {
                const king = s.kings[1-side]
                const pastKing = king >= 0 && (side === 0 ? sq < king - king%9 : sq >= king - king%9 + 9)
                const active = advance < 9 && !pastKing
                bonus += endgame * (defended ? 1.5 : .75)
                if (s.phase <= 5) {
                    bonus += endgame * (active ? 1.25 : -.5)
                    if (active && king >= 0 && Math.abs(sq%9 - king%9) <= 2) bonus += endgame * 2
                }
            }
            if (s.board[ahead]) bonus -= endgame / 2
            if ((sq%9 && s.board[sq-1] === p) || (sq%9 < 8 && s.board[sq+1] === p)) bonus += endgame / 2
        }
        if (kind === 2 && s.phase <= 5) {
            const king = s.kings[1-side]
            if (king >= 0) for (const {to,block} of steps[p][sq]) {
                if (s.board[block]) continue
                const distance = Math.abs(to%9 - king%9) + Math.abs(Math.floor(to/9) - Math.floor(king/9))
                if (distance <= 1 && to%9 >= 3 && to%9 <= 5 && (side === 0 ? to < 27 : to >= 63)) bonus += endgame
                if (!s.board[to] && !s.attacks[enemy+to]) bonus += 2
            }
        }
        total += (side ? -1 : 1) * Math.round(bonus)
    }
    // A lone minor has few ways into a well-defended palace after its last pawn goes.
    if (s.phase <= 2 && !rooks) {
        if (redMinors === 1 && !redPawns && blackGuards >= 3) total -= 24 * blackGuards
        if (blackMinors === 1 && !blackPawns && redGuards >= 3) total += 24 * redGuards
    }
    return total
}
