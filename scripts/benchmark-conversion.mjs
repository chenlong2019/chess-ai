// node scripts/benchmark-conversion.mjs <baseline/chess-ai.js> [depth=3] [workers=4]
import assert from 'node:assert/strict'
import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'
import * as current from '../src/xiangqi/engine/chess-ai.js'
import { isCheck } from '../src/xiangqi/engine/ChessPieceRule.js'
import { replay, input, advance } from './strength-replay.mjs'

// Material scenarios, with five different pawn placements per scenario. The last
// two families are controls; they are not counted as conversion opportunities.
const families = [
    ['horse-pawn', [[2,4,2]], false], ['cannon-pawn', [[6,5,6]], false],
    ['rook-pawn', [[1,6,1],[7,2,13]], false], ['two-horses', [[2,4,2],[6,5,2],[7,2,9]], false],
    ['horse-cannon', [[2,4,2],[6,5,6],[7,2,13]], true],
    ['rook-horse', [[1,6,1],[6,5,2],[7,2,8]], true],
    ['balanced', [[2,4,2],[7,2,9],[6,5,14]], true],
    ['defending', [[2,4,2],[7,2,8],[6,5,14]], true],
]
const placements = [[0,4],[2,3],[5,4],[6,3],[8,4]]
// Rotate and swap colors so the side on move in the two user diagrams is Red.
const diagrams = [
    ['game-horses','00a0c0000/0000b0000/000ba0000/e00000000/00000000e/700200000/000000e07/300000000/000059209/000004300'],
    ['game-rook-cannon','000bc0800/000db0000/a000a0000/e20100000/00e000000/00000000e/7000e0000/006000000/000040000/000054300'],
]
const [baselinePath, depthArg='3', workersArg='4'] = process.argv.slice(2)
const depth = Number(depthArg), concurrency = Math.min(availableParallelism(), Number(workersArg))
assert.ok(baselinePath && Number.isInteger(depth) && depth >= 1 && Number.isInteger(concurrency) && concurrency >= 1)
const baseline = await import(pathToFileURL(resolve(baselinePath)))

function play(index, candidateRed) {
    const diagram = diagrams[index - families.length * placements.length]
    const [family, extras, heldOut] = diagram ? [diagram[0], [], true] : families[Math.floor(index / placements.length)]
    const rows = Array.from({ length:10 }, () => Array(9).fill(0))
    for (const [x,y,p] of [[3,9,5],[5,9,4],[4,0,12],[3,0,11],[5,0,11],[2,0,10],
        ...extras,[...placements[index%5],7]]) {
        assert.equal(rows[y][x], 0)
        rows[y][x] = p
    }
    assert.ok(!isCheck(rows.slice().reverse(), false))
    const start = diagram ? [...diagram[1]].reverse().map(c => {
        if (c === '/' || c === '0') return c
        const p = parseInt(c,16)
        return (p > 7 ? p-7 : p+7).toString(16)
    }).join('') : rows.map(row => row.map(p => p.toString(16)).join('')).join('/')
    const game = replay({ start, board:start, red:true, history:[] })
    let outcome = 'limit', firstDrop = null, previous = null
    const moves = []
    for (let ply = 0; ply <= 120; ply++) {
        const engine = candidateRed === game.red ? current : baseline
        const { board, banned } = input(game)
        const history = game.history.map(h => engine.positionHash(h.before, h.turn === 'red'))
        const hash = engine.positionHash(board, game.red)
        const m = engine.chineseChessAI(board, game.red, { maxDepth:depth, timeLimit:60000, history, banned, book:false })
        if (!m) { outcome = game.red ? 'loss' : 'win'; break }
        if (!banned.length && history.filter(h => h === hash).length >= 2) { outcome = 'draw'; break }
        if (ply === 120) break
        // Compare scores from successive turns of the same attacking engine.
        if (game.red) {
            if (firstDrop === null && previous !== null && previous >= 120 && m.score <= previous-150)
                firstDrop = { ply, previous, score:m.score }
            previous = m.score
        }
        const code = [m.fx,m.fy,m.tx,m.ty].join('')
        advance(game, code)
        moves.push(code)
    }
    return { index, family, heldOut, candidateRed, start, outcome, firstDrop, moves }
}

if (!isMainThread) {
    for (const index of workerData) for (const candidateRed of [false,true])
        parentPort.postMessage(play(index, candidateRed))
} else {
    const count = families.length * placements.length + diagrams.length
    const groups = Array.from({length:Math.min(concurrency,count)}, () => [])
    for (let i=0;i<count;i++) groups[i%groups.length].push(i)
    await Promise.all(groups.map(indices => new Promise((done, fail) => {
        const worker = new Worker(new URL(import.meta.url), {workerData:indices, argv:process.argv.slice(2)})
        worker.on('message', row => console.log(JSON.stringify(row)))
        worker.on('error', fail)
        worker.on('exit', code => code ? fail(new Error('worker exit '+code)) : done())
    })))
}
