// Named continuations from the two actual decisions, with their shared reversible history.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {advance, input, replay} from '../../../scripts/strength-replay.mjs'
import {lastPlayedMove} from '../../../skills/xiangqi-engine/scripts/position.mjs'
import {isCheck} from '../../../src/xiangqi/engine/ChessPieceRule.js'
import {drawReason} from '../../../src/xiangqi/engine/draw.js'
import {moveKey} from '../../../src/xiangqi/engine/repetition.js'

const decode = path => JSON.parse(gunzipSync(readFileSync(path)))
const directory = process.argv.slice(2).find(arg=>arg!=='--json') ?? import.meta.dirname
const read = name => decode(join(directory,name+'.json.gz'))
const {hold} = decode(new URL('positions.json.gz',import.meta.url))
const {cases} = decode(new URL('../check-loops-2026-12-14/checks.json.gz',import.meta.url))
const lines = read('lines').scores['16777216']
const grades = read('grades').scores['8388608']

function after(game,code) {
    const [x,y,u,v] = [...code].map(Number)
    assert.ok(!drawReason(game.board,game.red?'red':'black',game.history))
    assert.ok(!input(game).banned.includes(moveKey(x,y,u,v)))
    const takes = !!game.board[v][u]
    advance(game,code)
    const check = isCheck(game.board.slice().reverse(),game.red)
    return [code,lastPlayedMove(game).name,takes,check]
}

function example(test,id,arm='quality') {
    const check = typeof id==='number'
    const row = check ? cases.find(r=>r.id===id) : hold.find(r=>r.id.startsWith(id))
    const key = check ? 'check-'+id : row.id
    const pairs = read(test).pairs.filter(p=>p.id===key)
    const record = pairs.find(p=>!p.rep)
    assert.notEqual(record.standard.bestMove,record[arm].bestMove)
    for (const other of pairs) for (const a of ['standard',arm]) {
        assert.equal(other[a].bestMove,record[a].bestMove)
    }
    const h = row.reversible ?? row
    const game = replay({start:h.origin,board:h.origin,red:true,history:[]})
    game.red = h.first==='red'
    const history = h.moves.map(m=>after(game,m))
    const choices = ['standard',arm].map(a=>{
        const {bestMove,completedDepth} = record[a]
        const line = (check ? lines : grades)[key][bestMove]
        assert.ok(!line.unusable && line.pv[0]===bestMove)
        const branch = {...game,history:[...game.history]}
        const moves = line.pv.map(code=>after(branch,code))
        const rating = check ? line.score : line.value
        const mate = check ? Math.abs(rating)>=997903 : line.unit==='mate'
        return {arm:a,move:bestMove,depth:completedDepth,reviewDepth:line.depth,rating,mate,moves}
    })
    return {id,origin:h.origin.replaceAll('/',''),first:h.first,side:game.red?'red':'black',test,history,choices}
}

const examples = [example('checks-dual',460),example('checks-off',93),example('checks-off',305),example('checks-off',521),
    example('hold-depth','d1f9b641','tacticalVerification'),example('hold-depth','c70f1590','tacticalVerification'),
    example('hold-off','a1588b6f'),example('hold-off','7c5db872')]
if (process.argv.includes('--json')) console.log(JSON.stringify(examples))
else for (const e of examples) {
    console.log(e.id,e.side,e.test)
    for (const c of e.choices) console.log(c.arm,c.depth,c.mate?'mate':c.rating,c.reviewDepth,
        c.moves.slice(0,8).map(([,name,takes,check])=>name+(takes?'吃':'')+(check?'将':'')).join(' '))
}
