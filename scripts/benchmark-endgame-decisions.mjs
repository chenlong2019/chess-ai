import assert from 'node:assert/strict'
import { chineseChessAI, moveToString } from '../src/xiangqi/engine/chess-ai.js'
import { moveKey } from '../src/xiangqi/engine/repetition.js'

const horse = '00a0c0000/0000b0000/000ba0000/e00000000/00000000e/700200000/000000e07/300000000/000059209/000004300'
const cannon = '000bc0800/000db0000/a000a0000/e20100000/00e000000/00000000e/7000e0000/006000000/000040000/000054300'
const decode = position => position.split('/').map(row => Array.from(row, p => parseInt(p, 16)))

function run(id, position, options) {
    const board = decode(position)
    const start = performance.now()
    const result = chineseChessAI(board, false, { book:false, maxDepth:32, timeLimit:4500,
        softTimeLimit:4200, nullMove:true, aspiration:true, ...options })
    assert.deepEqual(board, decode(position))
    console.log(JSON.stringify({ id, move:moveToString(result), score:result.score, depth:result.depth,
        reviewDepth:result.reviewDepth, nodes:result.finalindex, ms:Math.round(performance.now()-start),
        protections:result.stats?.quietProtections, pv:result.pv.slice(0, 5).map(moveToString) }))
    return result
}

for (const coords of [[4,0,5,0], [6,6,6,7], [5,8,4,6]]) {
    const keep = moveKey(...coords)
    const banned = Array.from({length:8100}, (_, i) => i).filter(i => i !== keep)
    for (const [mode, lmr, endgameQuiet] of [['baseline',true,false], ['full',false,false], ['quiet',true,true]]) {
        const result = run(coords.join('') + '-' + mode, horse, { banned, maxDepth:8, timeLimit:20000,
            softTimeLimit:0, lmr, endgameQuiet, exchangeReview:false, aspiration:false, profile:true })
        assert.equal(result.depth, 8)
    }
}

if (process.argv.includes('--timed')) {
    for (const [id, board] of [['horse', horse], ['cannon', cannon]]) {
        run(id+'-baseline', board, { endgameQuiet:false, exchangeReview:false })
        run(id+'-quiet', board, { exchangeReview:false })
        run(id+'-review', board, {})
        run(id+'-long', board, { timeLimit:12000, softTimeLimit:0 })
    }
}
