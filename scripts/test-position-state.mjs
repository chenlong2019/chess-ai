import assert from 'node:assert/strict'
import test from 'node:test'
import { createPositionState, buildPositionState, tacticalTerms } from '../src/xiangqi/engine/evaluate/position-state.js'
import { squareValues } from '../src/xiangqi/engine/evaluate/evaluate.js'
import { chineseChessAI, forcedWinDistance, playedPositionScore, positionHash, rankMoves } from '../src/xiangqi/engine/chess-ai.js'

function boardOf(pieces) {
    const b = Array.from({length:10}, () => Array(9).fill(0))
    for (const [x,y,p] of pieces) b[y][x] = p
    return b
}
function stateOf(pieces) { return buildPositionState(boardOf(pieces), createPositionState()) }

test('root halves cover the full one-ply choice after excluding a banned move', () => {
    const board = boardOf([[3,9,5],[4,0,12],[1,7,1],[1,2,13],[7,0,8],[4,5,7]])
    const snapshot = structuredClone(board)
    const opts = {book:false, maxDepth:1, timeLimit:2000, banned:[(7*9+1)*90+2*9+1]}
    const full = chineseChessAI(board,true,opts)
    const halves = [0,1].map(rootHalf => {
        let completed
        const m = chineseChessAI(board,true,{...opts,rootHalf,onIteration:it => { completed = it.move }})
        assert.equal(completed.score,m.score)
        assert.equal(completed.depth,1)
        assert.ok(!opts.banned.includes((m.fy*9+m.fx)*90+m.ty*9+m.tx))
        return m
    })
    assert.notDeepEqual([...halves[0].from,...halves[0].to],[...halves[1].from,...halves[1].to])
    assert.equal(Math.max(...halves.map(m=>m.score)), full.score)
    assert.deepEqual(board,snapshot)
})

test('endgame rewards an open general file, an active high pawn and palace horse control', () => {
    const score = pieces => tacticalTerms(stateOf(pieces))
    const kings = [[3,9,5],[4,0,12]]
    // Move an unrelated pawn onto the general's file to obstruct its palace control.
    assert.ok(score([...kings,[0,5,7]]) > score([...kings,[3,5,7]]))
    assert.ok(score([...kings,[5,2,7]]) > score([...kings,[5,0,7]]))
    assert.ok(score([...kings,[2,2,2]]) > score([...kings,[0,8,2]]))
    const pieces = [...kings,[5,2,7],[2,2,2]]
    assert.equal(score(pieces), -score(pieces.map(([x,y,p]) => [8-x,9-y,p<=7?p+7:p-7])))
})

test('river crossing increases pawn value symmetrically on each starting file', () => {
    for (const file of [0, 2, 4, 6, 8]) {
        const red = squareValues[7]
        const black = squareValues[14]
        for (const rank of [4, 5, 6]) assert.equal(red[rank][file], black[9-rank][file])
        assert.ok(red[5][file] - red[6][file] >= 20)
        assert.ok(red[4][file] - red[5][file] >= 20)
    }
})

test('distinct positions in the third opening line have independent cache keys', () => {
    const decode = s => s.split('/').map(row => Array.from(row, p => parseInt(p,16)))
    const a = decode('80abcba00/000000000/0d90d0009/e010e0e0e/000000000/000000000/707070787/002060260/000000000/003454301')
    const b = decode('80a0cba08/0000b0000/0d9000009/e0e0e0006/000000e00/000000000/707020707/000060200/000000000/103454301')
    assert.equal(new Set([positionHash(a,true),positionHash(a,false),positionHash(b,true),positionHash(b,false)]).size,4)
})

test('search, hints and legality probes accept a deeply frozen game board', async () => {
    const {canMove} = await import('../src/xiangqi/engine/ChessPieceRule.js')
    const board = boardOf([[4,9,5],[3,0,12],[0,8,1],[5,8,9],[0,5,13]])
    const before = structuredClone(board)
    board.forEach(Object.freeze)
    Object.freeze(board)
    const rules = Object.freeze(board.slice().reverse())
    assert.ok(canMove(rules,1,0,1,5)) // capture in the same row
    assert.ok(canMove(rules,1,0,4,0)) // capture across rows
    for (const red of [true,false,true]) {
        assert.ok(chineseChessAI(board,red,{maxDepth:4,timeLimit:500,verifyState:true,book:false}))
        assert.ok(rankMoves(board,red,20).length)
        assert.ok(Number.isFinite(playedPositionScore(board,red,50)))
    }
    assert.deepEqual(board,before)
})

test('live search reports completed depths and the final move evaluation', () => {
    const board = boardOf([[4,9,5],[3,0,12],[1,7,6],[2,6,7],[2,2,8],[4,2,13],[7,3,14]])
    const updates = []
    const move = chineseChessAI(board,false,{maxDepth:3,timeLimit:2000,onIteration: info => updates.push(info)})
    assert.deepEqual(updates.map(info => info.depth),[1,2,3])
    assert.deepEqual(updates.at(-1),{depth:move.depth,score:move.score})
})

test('candidate list retains all 44 opening moves when deepening runs out of time', () => {
    const board = ['89abcba98','000000000','0d00000d0','e0e0e0e0e','000000000','000000000','707070707','060000060','000000000','123454321']
        .map(row => Array.from(row, p => parseInt(p, 16)))
    const before = structuredClone(board)
    for (const red of [true, false]) {
        const moves = rankMoves(board, red, 0)
        assert.equal(moves.length, 44)
        assert.ok(moves.every(m => m.depth === 1 && Number.isFinite(m.score)))
        const deeper = rankMoves(board, red, 200)
        assert.deepEqual(deeper.map(m => m.name).sort(), moves.map(m => m.name).sort())
        assert.ok(deeper.some(m => m.depth > 1))
    }
    assert.deepEqual(board, before)
})

test('played position score sees a quiet horse mate despite the extra enemy rook', () => {
    const pieces = [[4,9,5],[3,9,4],[5,9,4],[4,8,2],[3,0,12],[1,6,9],[8,4,1]]
    for (const flipped of [false, true]) {
        const board = boardOf(flipped ? pieces.map(([x,y,p]) => [x,9-y,p<8?p+7:p-7]) : pieces)
        const score = playedPositionScore(board, flipped)
        assert.equal(Math.sign(score), flipped ? 1 : -1)
        assert.equal(forcedWinDistance(score), 1)
        const row = y => flipped ? 9-y : y
        board[row(7)][3] = board[row(6)][1]
        board[row(6)][1] = 0
        const terminal = playedPositionScore(board, !flipped)
        assert.equal(Math.sign(terminal), Math.sign(score))
        assert.equal(forcedWinDistance(terminal), 0)
    }
})

const geometry = [
    ['rook protects first friendly piece', [[0,9,1],[0,6,7],[0,4,8]],0,6,1],
    ['rook stops behind blocker', [[0,9,1],[0,6,7],[0,4,8]],0,4,0],
    ['horse open leg', [[4,5,2]],5,3,1],
    ['horse blocked leg', [[4,5,2],[4,4,14]],5,3,0],
    ['elephant clear eye', [[2,9,3]],4,7,1],
    ['elephant blocked eye', [[2,9,3],[3,8,14]],4,7,0],
    ['elephant river boundary', [[2,5,3]],4,3,0],
    ['advisor stays in palace', [[3,7,4]],2,6,0],
    ['advisor protects king', [[3,7,4],[4,8,5]],4,8,1],
    ['king palace boundary', [[3,7,5]],3,6,0],
    ['king horizontal step', [[3,7,5]],4,7,1],
    ['flying kings', [[4,0,12],[4,9,5]],4,0,1],
    ['pawn before crossing', [[2,5,7]],3,5,0],
    ['pawn after crossing', [[2,4,7]],3,4,1],
    ['cannon zero screens', [[0,9,6],[0,3,8]],0,3,0],
    ['cannon one screen', [[0,9,6],[0,7,14],[0,3,8]],0,3,1],
    ['cannon two screens', [[0,9,6],[0,7,14],[0,5,14],[0,3,8]],0,3,0],
    ['cannon protects friendly rook', [[0,9,6],[0,7,14],[0,3,1]],0,3,1],
    ['cannon empty square past screen', [[0,9,6],[0,7,14]],0,3,0],
]
for (const [name,pieces,x,y,n] of geometry) test(name,() => {
    assert.equal(stateOf(pieces).attacks[y*9+x], n)
    const mirror = pieces.map(([x,y,p]) => [x,9-y,p<=7?p+7:p-7])
    assert.equal(stateOf(mirror).attacks[90+(9-y)*9+x], n)
})

test('risk counts, material/PST and color symmetry', () => {
    const pieces = [[4,5,1],[4,4,14],[2,4,9],[4,9,5],[3,0,12]]
    const s = stateOf(pieces), square = 49
    tacticalTerms(s)
    assert.equal(s.attacks[90+square],2)
    assert.equal(s.cheapest[90+square],100)
    const protectedState = stateOf([...pieces,[2,5,1]])
    tacticalTerms(protectedState)
    assert.ok(protectedState.risk[square] < s.risk[square])
    assert.equal(stateOf([[4,5,1]]).risk[square],0)
    assert.equal(s.material+s.pst,pieces.reduce((n,[x,y,p])=>n+(p<8?1:-1)*squareValues[p][y][x],0))
    const flipped = stateOf(pieces.map(([x,y,p])=>[x,9-y,p<=7?p+7:p-7]))
    assert.equal(tacticalTerms(s),-tacticalTerms(flipped))
})

test('PVS and full-window search agree at fixed depth and restore the position', () => {
    const board = boardOf([[3,9,5],[4,0,12],[0,8,1],[0,5,9],[1,5,8]])
    const before = structuredClone(board), hash = positionHash(board,true)
    const common = {maxDepth:3,timeLimit:4000,lmr:false,verifyState:true}
    const full = chineseChessAI(board,true,{...common,pvs:false})
    const pvs = chineseChessAI(board,true,common)
    assert.equal(full.depth,3)
    assert.equal(pvs.score,full.score)
    assert.deepEqual(pvs.to,full.to)
    assert.deepEqual(board,before)
    assert.equal(positionHash(board,true),hash)
})

test('forced win in three plies ends with no legal reply', () => {
    const board = boardOf([[3,9,5],[4,0,12],[0,4,1],[1,1,2]])
    const options = {maxDepth:4,timeLimit:2000,verifyState:true}
    for (const red of [true,false,true]) {
        const m = chineseChessAI(board,red,options)
        assert.ok(m)
        if (red) assert.ok(m.score > 990000)
        board[m.ty][m.tx] = board[m.fy][m.fx]
        board[m.fy][m.fx] = 0
    }
    assert.equal(chineseChessAI(board,false,options),null)
})

test('interrupted deep search yields a legal move and preserves the root', async () => {
    const {canMove} = await import('../src/xiangqi/engine/ChessPieceRule.js')
    const board = boardOf([[4,9,5],[4,0,12],[4,5,7],[1,8,1],[6,7,2],[7,2,8],[2,2,13],[6,3,14]])
    const before = structuredClone(board)
    const m = chineseChessAI(board,true,{maxDepth:12,timeLimit:50,verifyState:true})
    assert.ok(m.depth < 12)
    assert.ok(canMove(board.slice().reverse(),9-m.fy,m.fx,9-m.ty,m.tx))
    assert.deepEqual(board,before)
})

test('completed PV is legal to replay and iteration costs survive timeouts', async () => {
    const {canMove} = await import('../src/xiangqi/engine/ChessPieceRule.js')
    const board = boardOf([[3,9,5],[4,0,12],[2,8,6],[5,7,2],[5,5,7],[7,2,13],[3,2,9],[1,3,14]])
    const snapshot = structuredClone(board)
    const result = chineseChessAI(board,true,{maxDepth:32,timeLimit:150,profile:true,verifyState:true,aspiration:true,fullPv:true,historyLmr:true})
    assert.deepEqual(board,snapshot)
    assert.equal(result.stats.iterations.at(-1).depth,result.depth)
    assert.ok(result.pv.length > 1)
    assert.deepEqual([result.pv[0].fx,result.pv[0].fy],result.from)
    assert.deepEqual([result.pv[0].tx,result.pv[0].ty],result.to)
    let red = true
    for (const {fx,fy,tx,ty} of result.pv) {
        assert.equal(board[fy][fx] < 8,red)
        assert.ok(canMove(board.slice().reverse(),9-fy,fx,9-ty,tx))
        board[ty][tx] = board[fy][fx]
        board[fy][fx] = 0
        red = !red
    }
})

test('deferred QSearch legality checks preserve full-width scores', () => {
    const board = boardOf([[4,9,5],[3,0,12],[1,7,6],[2,6,7],[2,2,8],[4,2,13],[7,3,14]])
    const common = {maxDepth:3,timeLimit:3000,pvs:false,fullPv:false}
    const before = chineseChessAI(board,true,{...common,leanQ:false})
    const after = chineseChessAI(board,true,{...common,leanQ:true})
    assert.equal(after.score,before.score)
    assert.deepEqual(after.to,before.to)
    assert.deepEqual(after.from,before.from)
})

test('check evasion generator retains every legal reply for both colors', async () => {
    const {canMove} = await import('../src/xiangqi/engine/ChessPieceRule.js')
    const {moveToString} = await import('../src/xiangqi/engine/chess-ai.js')
    const kings = [[4,9,5],[3,0,12]]
    const cases = [
        [...kings,[4,3,8],[0,7,1]],                  // interpose against rook
        [...kings,[3,7,9],[0,8,1]],                  // block horse leg
        [...kings,[4,2,13],[4,5,1],[0,7,1]],        // remove or add cannon screen
        [...kings,[4,2,13],[4,5,8],[0,7,1]],        // enemy-owned screen
        [...kings,[3,9,14],[3,8,1]],                // capture checking pawn
        [...kings,[4,2,13],[4,8,1],[3,7,9]],         // move the cannon screen onto the horse leg
        [...kings,[4,3,8],[3,7,9],[0,8,1]],         // rook and horse double check
        [[4,9,5],[4,0,12],[0,7,1]],                 // interpose between facing kings
    ]
    for (const pieces of cases) for (const red of [true,false]) {
        const board = boardOf(red ? pieces : pieces.map(([x,y,p]) => [x,9-y,p<8?p+7:p-7]))
        const rules = board.slice().reverse()
        // canMove also rejects replies leaving the two kings facing each other.
        const expected = []
        for (let fy=0; fy<10; fy++) for (let fx=0; fx<9; fx++) {
            const piece = board[fy][fx]
            if (!piece || (piece<8)!==red) continue
            for (let ty=0; ty<10; ty++) for (let tx=0; tx<9; tx++) {
                if (board[ty][tx] === (red ? 12 : 5)) continue
                if (canMove(rules,9-fy,fx,9-ty,tx)) expected.push(moveToString({fx,fy,tx,ty,piece}))
            }
        }
        assert.deepEqual(rankMoves(board,red,0).map(m => m.name).sort(),expected.sort())
        chineseChessAI(board,red,{maxDepth:2,timeLimit:1000,verifyState:true,book:false})
    }
})
