import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as current from '../src/xiangqi/engine/chess-ai.js'
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js'

const positions = [
    [[4,9,5],[4,0,12],[4,5,7],[1,8,1],[6,7,2],[7,2,8],[2,2,13],[6,3,14]],
    [[3,9,5],[4,0,12],[2,8,6],[5,7,2],[5,5,7],[7,2,13],[3,2,9],[1,3,14]],
    [[4,9,5],[3,0,12],[4,4,7],[2,5,7],[2,3,14],[5,3,14],[6,7,2],[2,2,9]],
]
function setup(pieces) {
    const board = Array.from({length:10},()=>Array(9).fill(0))
    for (const [x,y,p] of pieces) board[y][x] = p
    return board
}
const baseline = process.argv[2] ? await import(pathToFileURL(resolve(process.argv[2]))) : null
for (const [name,engine,options] of [
    ...(baseline ? [['previous',baseline,{}]] : []),
    ['alpha-beta',current,{pvs:false}], ['PVS',current,{lmr:false}], ['PVS+LMR',current,{}], ['selective SEE',current,{see:true}],
]) {
    for (const pieces of positions) engine.chineseChessAI(setup(pieces),true,{...options,maxDepth:3,timeLimit:2000})
    const rows = positions.map(pieces => {
        const start = performance.now()
        const m = engine.chineseChessAI(setup(pieces),true,{...options,maxDepth:4,timeLimit:2000,profile:true})
        const elapsed = performance.now()-start
        return {depth:m.depth,nodes:m.finalindex,ms:+elapsed.toFixed(1),nps:Math.round(1000*m.finalindex/elapsed),
            effectiveBranching:+Math.pow(m.finalindex,1/m.depth).toFixed(2),
            qRatio:m.stats && +(m.stats.qnodes/m.finalindex).toFixed(2),...m.stats}
    })
    console.log(name,JSON.stringify(rows))
}
if (baseline) {
    const results = []
    for (const pieces of positions) for (const newRed of [true,false]) {
        const board = setup(pieces), seen = new Map(), history = [], oldHistory = [], moves = []
        let outcome = 'ply limit', elapsedMs = 0, ply = 0
        for (;ply<100;ply++) {
            const red = ply%2===0, key = current.positionHash(board,red)
            seen.set(key,(seen.get(key)||0)+1)
            if (seen.get(key)===3) {outcome='repetition';break}
            const engine = red===newRed?current:baseline
            const start = performance.now()
            const m = engine.chineseChessAI(board,red,{maxDepth:6,timeLimit:200,history: engine === current ? history : oldHistory})
            elapsedMs += performance.now()-start
            if (!m) {outcome=red===newRed?'loss':'win';break}
            assert.ok(canMove(board.slice().reverse(),9-m.fy,m.fx,9-m.ty,m.tx))
            moves.push([m.fx,m.fy,m.tx,m.ty].join(''))
            oldHistory.push(baseline.positionHash(board,red))
            history.push(key)
            board[m.ty][m.tx]=board[m.fy][m.fx];board[m.fy][m.fx]=0
        }
        results.push({position:positions.indexOf(pieces)+1,newRed,outcome,ply,
            ...(outcome==='loss' ? {moves:moves.join(' '), finalBoard:board} : {}),msPerPly:Math.round(elapsedMs/Math.max(1,ply))})
    }
    console.log('paired matches',JSON.stringify(results))
}
