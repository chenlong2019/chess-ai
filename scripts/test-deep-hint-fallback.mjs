import assert from 'node:assert/strict'
import test from 'node:test'
import { JS_HINT_MAX_DEPTH, searchDeepHint } from '../src/xiangqi/deepHintFallback.js'
import { INITIAL_RED_BOTTOM_BOARD, forcedWinDistance, inspectHintPosition, positionHash } from '../src/xiangqi/engine/chess-ai.js'
import { RESUMED_CHECK_COST, moveKey } from '../src/xiangqi/engine/repetition.js'

const key = m => moveKey(m.fx, m.fy, m.tx, m.ty)
const encode = board => board.map(row => row.map(p => p.toString(16)).join('')).join('/')
function setup(pieces) {
    const board = Array.from({ length: 10 }, () => Array(9).fill(0))
    for (const [x, y, code] of pieces) board[y][x] = code
    return board
}
function after(board, m) {
    board = board.map(row => row.slice())
    board[m.ty][m.tx] = board[m.fy][m.fx]
    board[m.fy][m.fx] = 0
    return board
}
function historyInput(origin,first,line) {
    const moves = line.split(' ')
    let board = origin.split('/').map(row => Array.from(row,p => parseInt(p,16)))
    for (const code of moves) {
        const [fx,fy,tx,ty] = Array.from(code,Number)
        board = after(board,{fx,fy,tx,ty})
    }
    return {board,red:(first === 'red') === (moves.length % 2 === 0),reversible:{origin,first,moves}}
}
function only(board, red, move) {
    return inspectHintPosition(board, red).moves.map(key).filter(k => k !== key(move))
}
async function through(input, depth) {
    const results = []
    const cancel = new AbortController()
    try {
        await searchDeepHint(input, cancel.signal, r => {
            results.push(r)
            if (r.depth === depth) cancel.abort()
        })
    } catch (error) {
        assert.equal(error.name, 'AbortError')
        assert.ok(cancel.signal.aborted)
    }
    assert.deepEqual(results.map(r => r.depth), Array.from({length:depth}, (_, i) => i+1))
    return results.at(-1)
}

test('each side gets the best score across every allowed root at the same completed depth', async () => {
    const board = setup([[3,9,5],[4,0,12],[0,6,7],[8,3,14]])
    const initial = encode(board)
    for (const red of [true, false]) {
        const moves = inspectHintPosition(board, red).moves
        const separate = new Map()
        for (const m of moves) {
            const result = await through({board, red, banned: only(board,red,m)}, 3)
            assert.equal(key(result), key(m))
            separate.set(key(m), result.score)
        }
        const combined = await through({board,red}, 3)
        assert.equal(combined.score, Math.max(...separate.values()))
        assert.equal(separate.get(key(combined)), combined.score)
    }
    assert.equal(encode(board), initial)
})

test('a proven one-ply mate stops the deep search for red and black', async () => {
    const redBoard = setup([[3,9,5],[4,0,12],[0,1,1],[1,2,1]])
    for (const red of [true, false]) {
        const board = red ? redBoard : redBoard.slice().reverse().map(row => row.map(p => p ? (p < 8 ? p+7 : p-7) : 0))
        const updates = []
        const best = await searchDeepHint({board,red}, new AbortController().signal, r => updates.push(r))
        assert.deepEqual(updates, [best])
        assert.equal(best.depth, 1)
        assert.equal(best.proven, true)
        assert.equal(forcedWinDistance(best.score), 1)
        assert.deepEqual(inspectHintPosition(after(board,best),!red).moves, [])
    }
})

test('ongoing search yields to timers and aborts inside an unfinished iteration', async () => {
    const cancel = new AbortController()
    const updates = []
    let beats = 0
    const timer = setInterval(() => { beats++ }, 1)
    const watchdog = setTimeout(() => cancel.abort(), 5000)
    let interruption
    try {
        await assert.rejects(searchDeepHint({board: INITIAL_RED_BOTTOM_BOARD,red:true},cancel.signal,r => {
            updates.push(r.depth)
            if (r.depth === 2) interruption = setTimeout(() => cancel.abort(), 0)
        }), {name:'AbortError'})
    } finally {
        clearTimeout(watchdog)
        clearTimeout(interruption)
        clearInterval(timer)
    }
    assert.deepEqual(updates,[1,2])
    assert.ok(beats > 0)
    const already = new AbortController()
    already.abort()
    await assert.rejects(searchDeepHint({board:INITIAL_RED_BOTTOM_BOARD, red:true},already.signal,
        () => assert.fail('unexpected update')), {name:'AbortError'})
})

test('the search continues through the 32-ply cap with no candidate time budget', async () => {
    const board = '000b00000/00000c000/000ba0000/000000000/000000000/000000000/000000000/300000000/000000000/000e50000'
        .split('/').map(row => Array.from(row, p => parseInt(p,16)))
    const forced = {fx:4,fy:9,tx:3,ty:9}
    const input = {board,red:true,banned:only(board,true,forced)}
    const completed = []
    const result = await searchDeepHint(input,new AbortController().signal,r => completed.push(r.depth))
    assert.equal(JS_HINT_MAX_DEPTH,32)
    assert.deepEqual(completed,Array.from({length:32},(_,i) => i+1))
    assert.equal(key(result),key(forced))
    assert.equal(result.score,0)
})

test('full reversible history distinguishes neutral repetition, perpetual check and perpetual chase', async () => {
    const neutral = setup([[4,9,5],[5,0,12],[0,8,1],[8,1,8]])
    const checking = setup([[5,9,5],[3,0,12],[4,3,1]])
    const chasing = setup([[4,9,5],[5,0,12],[3,6,1],[2,2,9]])
    for (const [board,line,forced] of [[neutral,['0807','8182','0708','8281'],null],
                                       [checking,['4333','3040','3343','4030'],{fx:4,fy:3,tx:3,ty:3}],
                                       [chasing,['3626','2234','2636','3422'],{fx:3,fy:6,tx:2,ty:6}]]) {
        const reversible = {origin:encode(board),first:'red',moves:[...line,...line]}
        // A neutral third occurrence ends here. On the checking board, black
        // was entitled to return, but red must now choose a different move.
        const input = {board,red:true,reversible,banned:forced ? only(board,true,forced) : []}
        assert.equal(await searchDeepHint(input,new AbortController().signal,() => assert.fail('terminal root')),null)
        if (forced) {
            const valid = await through({...input,banned:[]},1)
            assert.notEqual(key(valid),key(forced))
        }
    }
})

test('hash-only history retains the legacy root repetition cost without inventing a draw', async () => {
    const board = setup([[3,9,5],[4,0,12],[0,6,1],[8,3,14]])
    const move = {fx:0,fy:6,tx:0,ty:5}
    const input = {board,red:true,banned:only(board,true,move)}
    const hash = positionHash(after(board,move),false)
    const plain = await through(input,1)
    const repeated = await through({...input,history:[hash,hash]},1)
    assert.notEqual(plain.score,0)
    assert.equal(repeated.score,plain.score-96)
    assert.equal(repeated.proven,false)
})

test('hint search compares a restarted check locally and preserves it when forced', async () => {
    const origin = '000000000/000c00000/000000000/000000000/e00000001/007000000/700000000/000800000/d00050000/000000000'
    const {board,red,reversible} = historyInput(origin,'black','3738 4849 3839 4948 3938 4849 0828 8444')
    const input = {board,red}
    const plain = await through(input,1)
    const resumed = await through({...input,reversible},1)
    assert.equal(key(resumed),moveKey(3,8,3,9))
    assert.equal(key(plain),key(resumed))
    assert.equal(resumed.score,plain.score-RESUMED_CHECK_COST)
    const banned = only(board,false,resumed)
    const forced = await through({...input,reversible,banned},4)
    const forcedPlain = await through({...input,banned},4)
    assert.equal(key(forced),key(resumed))
    assert.equal(forced.score,forcedPlain.score)
})

test('only the check played before a pause avoids immediate checkmate or stalemate', async () => {
    const origin = '00a000000/0000c0000/0000a0000/000000000/000000000/000091008/000000000/000000000/000005000/000000000'
    const input = historyInput(origin,'red','5551 4140 5150 4041 5051 4140 5859 4537')
    const {board} = input
    const candidates = inspectHintPosition(board,true).moves
    const defenses = [], stalemateOnly = []
    for (const candidate of candidates) {
        const next = after(board,candidate)
        const ends = inspectHintPosition(next,false).moves.map(reply => inspectHintPosition(after(next,reply),true))
            .filter(answer => !answer.moves.length)
        if (!ends.length) defenses.push(key(candidate))
        else if (!ends.some(answer => answer.checked)) stalemateOnly.push(key(candidate))
    }
    assert.equal(candidates.length,16)
    assert.deepEqual(stalemateOnly,[moveKey(5,1,4,1)])
    assert.deepEqual(defenses,[moveKey(5,1,5,0)])
    const best = await through(input,3)
    assert.equal(key(best),defenses[0])
})

test('a validated sixty-ply quiet history terminates before reporting any move', async () => {
    const origin = setup([[3,9,5],[5,0,12],[0,9,1],[8,0,8]])
    const redCircuit = [[0,9],[1,9],[1,8],[1,7],[0,7],[0,8]]
    const blackCircuit = [[8,0],[7,0],[7,1],[7,2],[7,3],[8,3],[8,2]]
    let board=origin, red=true
    const moves=[], seen=new Set([positionHash(board,red)])
    for (let i=0;i<60;i++) {
        const circuit = red ? redCircuit : blackCircuit
        const step = Math.floor(i/2)
        const [fx,fy] = circuit[step % circuit.length]
        const [tx,ty] = circuit[(step+1) % circuit.length]
        const m={fx,fy,tx,ty}
        moves.push(`${m.fx}${m.fy}${m.tx}${m.ty}`)
        board=after(board,m)
        red=!red
        const hash=positionHash(board,red)
        assert.ok(!seen.has(hash))
        seen.add(hash)
    }
    const input={board,red,reversible:{origin:encode(origin),first:'red',moves}}
    assert.equal(await searchDeepHint(input,new AbortController().signal,() => assert.fail('unexpected move')),null)
})
