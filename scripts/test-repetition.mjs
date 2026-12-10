import assert from 'node:assert/strict'
import test from 'node:test'
import { positionHash, chineseChessAI, rankMoves, positionScore, playedPositionScore } from '../src/xiangqi/engine/chess-ai.js'
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js'
import { moveKey, repetitionBans } from '../src/xiangqi/engine/repetition.js'
import { cloudMoveAllowed, drawReason, reversibleHistory } from '../src/xiangqi/engine/draw.js'

function replay(setup, line, count, first = 'red') {
    let board = Array.from({length:10}, () => Array(9).fill(0))
    let pieces = setup.map(([x,y,code], id) => {
        board[y][x] = code
        return {id, color:code < 8 ? 'red' : 'black', at:{row:y,col:x}}
    })
    const history = []
    let turn = first
    for (let i=0; i<count; i++) {
        const [fx,fy,tx,ty] = line[i % line.length]
        assert.ok(canMove(board.slice().reverse(),9-fy,fx,9-ty,tx))
        const after = structuredClone(board)
        after[ty][tx] = after[fy][fx]
        after[fy][fx] = 0
        history.push({turn,pieces,before:board,after,hash:positionHash(board,turn==='red'),
            move:{from:{col:fx,row:fy},to:{col:tx,row:ty}}})
        pieces = pieces.filter(p => p.at.col!==tx || p.at.row!==ty)
            .map(p => p.at.col===fx && p.at.row===fy ? {...p,at:{col:tx,row:ty}} : p)
        board = after
        turn = turn === 'red' ? 'black' : 'red'
    }
    return {board, turn, history, bans:repetitionBans(history,pieces,board,turn)}
}

for (const [reason, setup, line] of [
    ['长将', [[5,9,5],[3,0,12],[4,3,1]], [[4,3,3,3],[3,0,4,0],[3,3,4,3],[4,0,3,0]]],
    ['长捉', [[4,9,5],[5,0,12],[3,6,1],[2,2,9]], [[3,6,2,6],[2,2,3,4],[2,6,3,6],[3,4,2,2]]],
]) {
    test(reason + ' bans the aggressor, preserving alternatives and defensive replies', () => {
        const key = moveKey(...line[0])
        assert.equal(replay(setup,line,4).bans.size,0)
        assert.equal(replay(setup,line,7).bans.size,0)
        const {board,bans,turn,history} = replay(setup,line,8)
        assert.equal(bans.get(key),reason)
        assert.equal(drawReason(board,turn,history),null)
        const excluded = [...bans.keys()]
        assert.equal(rankMoves(board,true,0,excluded).length,rankMoves(board,true,0).length-1)
        const ai = chineseChessAI(board,true,{banned:excluded,maxDepth:2,timeLimit:100})
        assert.ok(ai && !bans.has(moveKey(ai.fx,ai.fy,ai.tx,ai.ty)))
    })
}
test('neutral repetition draws only on the third occurrence', () => {
    const setup = [[4,9,5],[5,0,12],[0,8,1],[8,1,8]]
    const line = [[0,8,0,7],[8,1,8,2],[0,7,0,8],[8,2,8,1]]
    const earlier = replay(setup,line,4)
    assert.equal(drawReason(earlier.board,earlier.turn,earlier.history),null)
    const {bans,board,turn,history} = replay(setup,line,8)
    assert.equal(bans.size,0)
    assert.equal(drawReason(board,turn,history),'threefold')
})

// Last two cycles from the completed one-minute self-play games, before the
// defender's evasion used to end the game before the checking side could vary.
for (const [id, encoded, first, codes] of [
    [5, '000010a00/0000b0100/00000c090/000000000/00a00000e/706000000/0000e00d7/000030000/000040000/083504000',
        'red', ['6162','5251','6261','5152']],
    [36, '00abc0000/0000b0000/0000a0900/e20000000/000000000/700000001/000000000/000d34000/000050000/003000080',
        'black', ['7978','4849','7879','4948']],
]) {
    test('the defender can return to the start of the checks in game ' + id, () => {
        const setup = encoded.split('/').flatMap((rank,y) => Array.from(rank,(code,x) => [x,y,parseInt(code,16)]))
            .filter(([, , code]) => code !== 0)
        const line = codes.map(code => Array.from(code,Number))
        const {board,turn,history,bans} = replay(setup,line,8,first)
        assert.equal(drawReason(board,turn,history),null)
        assert.equal(drawReason(board,turn,history,false),'threefold')
        assert.equal(bans.get(moveKey(...line[0])),'长将')
        assert.deepEqual(reversibleHistory(board,turn,history), { origin:encoded, first, moves:[...codes,...codes] })
    })
}

test('the reversible suffix resets after a capture and starts with the actual side to move', () => {
    const setup = [[4,9,5],[5,0,12],[0,8,1],[8,1,8],[0,6,14]]
    const line = [[0,8,0,7],[8,1,8,2],[0,7,0,6],[8,2,8,3]]
    const {board,turn,history} = replay(setup,line,4)
    const before = history[3].before.map(row => row.map(n => n.toString(16)).join('')).join('/')
    assert.deepEqual(reversibleHistory(board,turn,history), { origin:before, first:'black', moves:['8283'] })
    assert.deepEqual(reversibleHistory(history[3].before, 'black', history.slice(0,3)),
        { origin:before, first:'black', moves:[] })
})

test('cloud moves use the current rule history even when the recommendation is cached', () => {
    const setup = [[4,9,5],[5,0,12],[0,8,1],[8,1,8],[0,6,14]]
    const cycle = [[0,8,0,7],[8,1,8,2],[0,7,0,8],[8,2,8,1]]
    const fresh = replay(setup,cycle,0)
    assert.ok(cloudMoveAllowed(fresh.board,fresh.turn,[],[],'0807'))
    assert.equal(cloudMoveAllowed(fresh.board,fresh.turn,[],[moveKey(0,8,0,6)],'0807'),false)
    assert.equal(cloudMoveAllowed(fresh.board,fresh.turn,[],[],'0817'),false)
    const third = replay(setup,cycle,3)
    assert.equal(cloudMoveAllowed(third.board,third.turn,third.history,[],'8281'),false)
    const repeated = replay(setup,cycle,4)
    assert.deepEqual(repeated.board,fresh.board)
    assert.equal(cloudMoveAllowed(repeated.board,repeated.turn,repeated.history,[],'0806'),false)
})

// In game 27 the king is in check, and taking the last pawn saves half a point.
const game27 = '000b00000/00000c000/000ba0000/000000000/000000000/000000000/000000000/300000000/000000000/000e50000'
test('the local engine handles cloud moves that capture the last attacker', () => {
    const board = game27.split('/').map(rank => Array.from(rank, n => parseInt(n,16)))
    assert.ok(canMove(board.slice().reverse(),0,4,0,3))
    assert.equal(cloudMoveAllowed(board,'red',[],[],'4939'),false)
})
test('game 27 ply 190 sees the drawing check evasion beyond the principal search horizon', () => {
    const board = game27.split('/').map(rank => Array.from(rank, n => parseInt(n, 16)))
    board[8][3] = 14
    board[9][3] = 2
    const advance = moveKey(3,8,3,9)
    const banned = rankMoves(board, false, 0)
        .map(({from, to}) => moveKey(from.col, from.row, to.col, to.row))
        .filter(key => key !== advance)
    const move = chineseChessAI(board, false, { banned, maxDepth:1, timeLimit:2000, verifyState:true })
    assert.deepEqual([move.from, move.to, move.depth, move.score], [[3,8], [3,9], 1, 0])
})

for (const red of [true, false]) {
    test('capturing the last attacker draws for ' + (red ? 'red' : 'black') + ' in search and analysis', () => {
        const original = game27.split('/').map(rank => Array.from(rank, n => parseInt(n, 16)))
        const board = red ? original : original.reverse().map(rank => rank.map(p => p ? (p > 7 ? p - 7 : p + 7) : 0))
        const snapshot = structuredClone(board)
        const rank = red ? 9 : 0
        const after = structuredClone(board)
        after[rank][3] = after[rank][4]
        after[rank][4] = 0

        assert.equal(drawReason(board, red ? 'red' : 'black', []), null)
        assert.equal(drawReason(after, red ? 'black' : 'red', []), 'no attacking material')
        const best = chineseChessAI(board, red, { maxDepth:4, timeLimit:2000, verifyState:true })
        assert.deepEqual([best.from, best.to, best.score], [[4,rank], [3,rank], 0])
        for (const time of [0, 80]) {
            const candidates = rankMoves(board, red, time)
            const capture = candidates.find(m => m.to.col === 3 && m.to.row === rank)
            assert.equal(capture.score, 0)
            assert.equal(capture.depth, 1)
        }
        assert.equal(chineseChessAI(after, !red), null)
        assert.deepEqual(rankMoves(after, !red), [])
        assert.equal(positionScore(after, !red), 0)
        assert.equal(playedPositionScore(after, !red), 0)
        assert.deepEqual(board, snapshot)
    })
}
