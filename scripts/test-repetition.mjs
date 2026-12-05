import assert from 'node:assert/strict'
import test from 'node:test'
import { positionHash, chineseChessAI, rankMoves } from '../src/xiangqi/engine/chess-ai.js'
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js'
import { moveKey, repetitionBans } from '../src/xiangqi/engine/repetition.js'

function replay(setup, line, count) {
    let board = Array.from({length:10}, () => Array(9).fill(0))
    let pieces = setup.map(([x,y,code], id) => {
        board[y][x] = code
        return {id, color:code < 8 ? 'red' : 'black', at:{row:y,col:x}}
    })
    const history = []
    for (let i=0; i<count; i++) {
        const [fx,fy,tx,ty] = line[i % line.length]
        assert.ok(canMove(board.slice().reverse(),9-fy,fx,9-ty,tx))
        const after = structuredClone(board)
        after[ty][tx] = after[fy][fx]
        after[fy][fx] = 0
        history.push({turn:i%2?'black':'red',pieces,before:board,after,hash:positionHash(board,i%2===0),
            move:{from:{col:fx,row:fy},to:{col:tx,row:ty}}})
        pieces = pieces.map(p => p.at.col===fx && p.at.row===fy ? {...p,at:{col:tx,row:ty}} : p)
        board = after
    }
    return {board, bans:repetitionBans(history,pieces,board,count%2?'black':'red')}
}

for (const [reason, setup, line] of [
    ['长将', [[5,9,5],[3,0,12],[4,3,1]], [[4,3,3,3],[3,0,4,0],[3,3,4,3],[4,0,3,0]]],
    ['长捉', [[4,9,5],[5,0,12],[3,6,1],[2,2,9]], [[3,6,2,6],[2,2,3,4],[2,6,3,6],[3,4,2,2]]],
]) {
    test(reason + ' bans the aggressor, preserving alternatives and defensive replies', () => {
        const key = moveKey(...line[0])
        assert.equal(replay(setup,line,4).bans.size,0)
        assert.equal(replay(setup,line,7).bans.size,0)
        const {board,bans} = replay(setup,line,8)
        assert.equal(bans.get(key),reason)
        const excluded = [...bans.keys()]
        assert.equal(rankMoves(board,true,0,excluded).length,rankMoves(board,true,0).length-1)
        const ai = chineseChessAI(board,true,{banned:excluded,maxDepth:2,timeLimit:100})
        assert.ok(ai && !bans.has(moveKey(ai.fx,ai.fy,ai.tx,ai.ty)))
    })
}
test('quiet repetition stays playable', () => {
    const {bans} = replay([[4,9,5],[5,0,12],[0,8,1],[8,1,8]],
        [[0,8,0,7],[8,1,8,2],[0,7,0,8],[8,2,8,1]],8)
    assert.equal(bans.size,0)
})
