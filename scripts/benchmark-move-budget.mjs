import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const data = JSON.parse(readFileSync(new URL('./positions-v1.json', import.meta.url)))
const engine = process.argv[2] && process.argv[2] !== '-' ? await import(pathToFileURL(resolve(process.argv[2]))) :
    await import('../src/xiangqi/engine/chess-ai.js')
const options = JSON.parse(process.env.SEARCH_OPTIONS || '{}')
const budget = options.timeLimit ?? 4200
for (const id of ['line-1-ply-3', 'line-2-ply-3', 'line-3-ply-3', 'line-2-ply-22', 'cannons']) {
    const f = data.find(f => f.id === id)
    const board = f.board.split('/').map(row => Array.from(row, p => parseInt(p, 16)))
    const decode = h => h.board.split('/').map(row => Array.from(row, p => parseInt(p, 16)))
    const history = f.history.map(h => engine.positionHash(decode(h), h.red))
    engine.chineseChessAI(board, f.red, {maxDepth:3, timeLimit:300, history})
    const start = performance.now()
    const layers = []
    const m = engine.chineseChessAI(board, f.red, {maxDepth:32, timeLimit:budget, history,
        aspiration: budget >= 3000, nullMove: true, ...options,
        onIteration: ({depth}) => layers.push({depth, ms:Math.round(performance.now()-start)})})
    const ms = Math.round(performance.now()-start)
    assert.ok(f.legal.split(' ').includes([m.fx,m.fy,m.tx,m.ty].join('')))
    console.log(JSON.stringify({id, budget, depth:m.depth, score:m.score, nodes:m.finalindex, ms,
        move:[m.fx,m.fy,m.tx,m.ty].join(''), layers}))
}
