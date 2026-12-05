import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chineseChessAI } from '../src/xiangqi/engine/chess-ai.js'

const fixtures = JSON.parse(readFileSync(new URL('./positions-v1.json', import.meta.url)))
const decode = board => board.split('/').map(row=>Array.from(row,p=>parseInt(p,16)))

for (const fixture of fixtures) {
    test('efficiency switches preserve fixed-depth search: ' + fixture.id, () => {
        const board = decode(fixture.board), snapshot = structuredClone(board)
        const run = options => chineseChessAI(board,fixture.red,{
            maxDepth:3,timeLimit:10000,verifyState:true,pvs:true,lmr:false,...options
        })
        const reference = run({reuseTables:false,compactMoves:false})
        for (const config of [{lazyOrder:true},{packedTT:true},{fastEvaluation:true},{aspiration:true}]) {
            const result = run(config)
            assert.equal(!!result,!!fixture.legal)
            if (result) {
                const code = [result.fx,result.fy,result.tx,result.ty].join('')
                assert.ok(fixture.legal.split(' ').includes(code))
                assert.equal(result.depth,reference.depth)
                assert.equal(result.score,reference.score)
                if (config.aspiration && fixture.id === 'horse-rook') {
                    const child = board.map(row => row.slice())
                    child[result.ty][result.tx] = child[result.fy][result.fx]
                    child[result.fy][result.fx] = 0
                    const defense = chineseChessAI(child,!fixture.red,{maxDepth:2,timeLimit:5000})
                    assert.equal(defense.score,-(result.score + 1))
                } else {
                    assert.deepEqual(result.from,reference.from)
                    assert.deepEqual(result.to,reference.to)
                }
            }
            assert.deepEqual(board,snapshot)
        }
    })
}
