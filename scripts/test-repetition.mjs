import assert from 'node:assert/strict'
import test from 'node:test'
import { checkCycleScore, MATE_SCORE, positionHash, chineseChessAI, rankMoves, positionScore, playedPositionScore } from '../src/xiangqi/engine/chess-ai.js'
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js'
import { CHECK_LOOP_COST, RESUMED_CHECK_COST, checkingHistory, moveKey, repetitionBans } from '../src/xiangqi/engine/repetition.js'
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

function sequence(origin, first, codes) {
    const setup = origin.split('/').flatMap((row,y) => Array.from(row,(p,x) => [x,y,parseInt(p,16)]))
        .filter(([, , piece]) => piece)
    const line = codes.split(' ').map(code => Array.from(code,Number))
    const state = replay(setup, line, line.length, first)
    return {...state, reversible:reversibleHistory(state.board, state.turn, state.history)}
}

const checkOrigin = '000000000/000c00000/000000000/000000000/e00000001/007000000/700000000/000800000/d00050000/000000000'
const checkLine = '3738 4849 3839 4948 3938 4849 0828 8444'
const keyOf = m => moveKey(m.fx, m.fy, m.tx, m.ty)

test('only a reversible return check goes to local search after the first evasion', () => {
    const {board,turn,history,reversible} = sequence(checkOrigin, 'black', '3738 4849 3839 4948')
    const checks = checkingHistory(board, false, reversible)
    assert.equal(checks.check, moveKey(3,9,3,8))
    assert.equal(checks.resumed, false)
    assert.deepEqual(checks.beforeCheck, history.at(-2).before)
    assert.equal(cloudMoveAllowed(board,turn,history,[],'3938'),false)
    assert.equal(checkingHistory(board, false, {moves:['9999','4948']}), null)
    assert.equal(checkingHistory(board, false, {moves:[...Array(56).fill('4849'),'3839','4948']}), null)
    // Moving the rook back to its original file no longer gives check.
    const ordinary = sequence(checkOrigin,'black','3738 4849')
    assert.equal(checkingHistory(ordinary.board, false, ordinary.reversible), null)
})

test('a one-turn pause does not reset a reproducible checking loop, for either color', () => {
    for (const red of [false,true]) {
        const origin = red ? checkOrigin.split('/').reverse().map(row => Array.from(row, p => {
            const piece = parseInt(p,16)
            return (piece ? piece > 7 ? piece-7 : piece+7 : 0).toString(16)
        }).join('')).join('/') : checkOrigin
        const flip = code => red ? code.replace(/([0-8])([0-9])/g, (_,x,y) => x+(9-y)) : code
        const {board,turn,history,bans,reversible} = sequence(origin, red ? 'red' : 'black', flip(checkLine))
        const check = moveKey(...Array.from(flip('3839'),Number))
        const saved = structuredClone(board)
        assert.deepEqual(checkingHistory(board, red, reversible), {check, resumed:true})
        assert.ok(!bans.has(check))
        assert.equal(cloudMoveAllowed(board,turn,[],[],flip('3839')), true)
        assert.equal(cloudMoveAllowed(board,turn,history,[],flip('3839')), false)
        assert.equal(cloudMoveAllowed(board,turn,history,[],flip('3832')), true)
        const options = {book:false, timeLimit:3000, maxDepth:1, verifyState:true, history:history.map(s => s.hash)}
        const plain = chineseChessAI(board, red, options)
        const revised = chineseChessAI(board, red, {...options, reversible})
        assert.equal(keyOf(plain), check)
        assert.equal(keyOf(revised), check)
        assert.equal(revised.score, plain.score - RESUMED_CHECK_COST)
        const halves = [0,1].map(rootHalf => chineseChessAI(board,red,{...options,reversible,rootHalf}))
        assert.equal(halves.find(m => keyOf(m) === check)?.score, revised.score)
        const banned = rankMoves(board,red,0).map(({from,to}) => moveKey(from.col,from.row,to.col,to.row)).filter(k => k !== check)
        const only = chineseChessAI(board, red, {...options, reversible, banned})
        assert.equal(keyOf(only), check)
        assert.equal(only.score, plain.score)
        assert.deepEqual(board,saved)
    }
})

test('a blocked escape makes the old check a new threat', () => {
    const origin = '001b0b000/0000c0700/00000000a/000000000/000000000/000000300/000000000/000860000/000050000/000000000'
    const {board,turn,history,reversible} = sequence(origin,'red','2025 3734 4849 8264 2521 4142 2122 4241 2221 4142 4748 5041')
    assert.equal(checkingHistory(board,true,reversible),null)
    assert.ok(cloudMoveAllowed(board,turn,history,[],'2122'))
})

test('a non-checking alternative can overtake a restart even at shallow depth', () => {
    const origin = '0000c0000/000000000/000000000/000080000/100000000/000000000/70000800e/000032000/009045000/003400000'
    const {board,history,reversible} = sequence(origin,'black','2836 0400 4041 0001 4140 0100 4041 5859 4373')
    const options = {book:false, timeLimit:3000, maxDepth:1, history:history.map(s => s.hash), verifyState:true}
    const plain = chineseChessAI(board,true,options)
    const revised = chineseChessAI(board,true,{...options,reversible})
    assert.equal(keyOf(plain),moveKey(0,0,0,1))
    assert.equal(keyOf(revised),moveKey(5,9,5,8))
    assert.ok(revised.score > plain.score - RESUMED_CHECK_COST)
})

test('a restart can be the only way to stop mate, and proved outcomes keep their scores', () => {
    const origin = '00a000000/0000c0000/0000a0000/000000000/000000000/000091008/000000000/000000000/000005000/000000000'
    const {board,reversible} = sequence(origin,'red','5551 4140 5150 4041 5051 4140 5859 4537')
    const move = chineseChessAI(board,true,{reversible,book:false,timeLimit:3000,maxDepth:4,verifyState:true})
    assert.equal(keyOf(move), moveKey(5,1,5,0))
    for (const score of [0,MATE_SCORE-9,9-MATE_SCORE]) assert.equal(checkCycleScore(score, CHECK_LOOP_COST),score)
    assert.equal(checkCycleScore(8,CHECK_LOOP_COST),1)
    assert.equal(checkCycleScore(-8,CHECK_LOOP_COST),-8-CHECK_LOOP_COST)
})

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
        const colliding=history.map(step=>({...step,hash:0}))
        assert.deepEqual(repetitionBans(colliding,history[0].pieces,board,turn),bans)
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
