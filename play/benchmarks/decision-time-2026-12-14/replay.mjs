// Recheck legal PVs, four-ply checking cycles and all game endings with the app rules.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { advance, input, replay } from '../../../scripts/strength-replay.mjs'
import { canMove, isCheck } from '../../../src/xiangqi/engine/ChessPieceRule.js'
import { drawReason } from '../../../src/xiangqi/engine/draw.js'
import { moveKey } from '../../../src/xiangqi/engine/repetition.js'

const decode = path => JSON.parse(gunzipSync(readFileSync(path)))
const read = name => decode(join(process.argv[2] ?? import.meta.dirname, name + '.json.gz'))
const {hold, newgames} = decode(new URL('positions.json.gz', import.meta.url))
const horizon = decode(new URL('horizon.json.gz', import.meta.url))
const {cases} = decode(new URL('../check-loops-2026-12-14/checks.json.gz', import.meta.url))
const studies = new Map(cases.map(c => ['check-' + c.id, c]))
const decisions = new Map(hold.map(t => [t.id,t]))
const turn = game => game.red ? 'red' : 'black'
const encode = board => board.map(rank => rank.map(x => x.toString(16)).join('')).join('/')
const inCheck = game => isCheck(game.board.slice().reverse(),game.red)
const count = (rows, fn) => rows.filter(fn).length

function start({origin, first}) {
    const game = replay({start:origin, board:origin, red:true, history:[]})
    game.red = first === 'red'
    return game
}

function step(game, code) {
    assert.match(code,/^[0-8][0-9][0-8][0-9]$/)
    assert.ok(!input(game).banned.includes(moveKey(...Array.from(code,Number))), 'banned ' + code)
    assert.ok(!drawReason(game.board,turn(game),game.history),'continued after draw')
    advance(game,code)
}

function play(row, moves) {
    const h = row.reversible ?? row, game = start(h), checks = [], loops = []
    for (const [index,code] of [...h.moves, ...moves].entries()) {
        step(game,code)
        checks.push(inCheck(game))
        const at = index-h.moves.length
        if (at>=0 && at%2===1 && !checks.at(-1) && checks.at(-2) && !checks.at(-3) && checks.at(-4) &&
            encode(game.history.at(-4).before)===encode(game.board)) loops.push(at)
    }
    return {game, loops}
}

function ending(game, length, limit) {
    const rules = game.board.slice().reverse(), bans = new Set(input(game).banned)
    let barred = false
    for (const {at:{row:y,col:x},color} of game.pieces) {
        if (color!==turn(game)) continue
        for (let v=0;v<10;v++) for (let u=0;u<9;u++) {
            if (!canMove(rules,9-y,x,9-v,u)) continue
            if (bans.has(moveKey(x,y,u,v))) { barred=true; continue }
            const reason = drawReason(game.board,turn(game),game.history)
            if (reason) return {result:'1/2-1/2', reason}
            assert.equal(length,limit,'unfinished game')
            return {result:'*',reason:'ply limit'}
        }
    }
    return {result:game.red?'0-1':'1-0',reason:barred?'all moves prohibited by repetition':inCheck(game)?'checkmate':'stalemate'}
}

for (const row of [...hold, ...newgames]) {
    const full = replay({start:row.rootBoard, history:row.prefixMoves, board:row.board, red:row.turn==='red'})
    const {game} = play(row,[])
    assert.deepEqual(game.board,full.board)
    assert.equal(game.red,full.red)
    assert.equal(row.quietPlies,row.reversible.moves.length)
    assert.deepEqual(input(game).banned,input(full).banned)
}
for (const name of ['hold-off','hold-lite','checks-lite']) {
    const data = read(name), arms = ['standard','adaptive']
    const measured = data.pairs.map(pair => {
        const row = (data.dataset==='hold'?decisions:studies).get(pair.id)
        return arms.map(a => {
            const {bestMove, pv=[bestMove]} = pair[a]
            assert.equal(pv[0],bestMove)
            const {loops} = play(row,pv)
            return {old:bestMove===row.old, long:pv.length>=4, first4:loops.includes(3), loop:loops.length>0}
        })
    })
    console.log(name,'legal decisions',measured.length*2)
    if (data.dataset==='checks') {
        const common = measured.filter(p => p.every(s => s.long))
        for (const [i,a] of arms.entries()) console.log(a,'old, any loop, >=4, first4, both >=4, paired first4',
            ...['old','loop','long','first4'].map(k => count(measured,p => p[i][k])),common.length,count(common,p => p[i].first4))
    }
}
for (const line of read('lines')) {
    assert.equal(line.move,line.pv[0])
    assert.ok(line.nodes <= line.limit)
    play(studies.get(line.id),line.pv)
}
for (const row of horizon.cases) {
    assert.equal(row.best,row.pv[0])
    play(decisions.get(row.id),row.pv)
}
for (const grade of Object.values(horizon.teacher)) {
    assert.equal(grade.move,'1626')
    assert.equal(grade.unusable,undefined)
    play(decisions.get(horizon.thirdMove),grade.pv)
}
for (const scores of Object.values(read('grades').scores)) {
    for (const [id,moves] of Object.entries(scores)) for (const [code,line] of Object.entries(moves)) {
        if (line.unusable) continue
        assert.equal(code,line.pv[0])
        play(decisions.get(id),line.pv)
    }
}
const {games, maxPlies} = read('games')
const starts = new Map(newgames.map(s => [s.id,s])), seen = new Set()
for (const {openingId,red,result,reason,moves} of games) {
    const key = openingId + red
    assert.ok(['a','b'].includes(red) && !seen.has(key) && starts.has(openingId))
    seen.add(key)
    const {game} = play(starts.get(openingId),moves)
    assert.deepEqual(ending(game,moves.length,maxPlies),{result,reason})
}
assert.equal(seen.size,2*starts.size)
console.log('games, plies checked',games.length,games.reduce((n,g) => n+g.moves.length,0))
