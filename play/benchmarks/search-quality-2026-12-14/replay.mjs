// Replay the positions and games using the same bans and draw rules as the app.
import assert from 'node:assert/strict'
import { createReadStream, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { gunzipSync } from 'node:zlib'
import { advance, input, replay } from '../../../scripts/strength-replay.mjs'
import { canMove, isCheck } from '../../../src/xiangqi/engine/ChessPieceRule.js'
import { drawReason } from '../../../src/xiangqi/engine/draw.js'
import { checkingHistory, moveKey } from '../../../src/xiangqi/engine/repetition.js'

const decode = path => JSON.parse(gunzipSync(readFileSync(path)))
const read = name => decode(join(process.argv[2] ?? import.meta.dirname, name+'.json.gz'))
const {hold,newgames} = decode(new URL('positions.json.gz',import.meta.url))
const {cases} = decode(new URL('../check-loops-2026-12-14/checks.json.gz',import.meta.url))
const checks = new Map(cases.map(r => ['check-'+r.id,r]))
const normal = new Map(hold.map(r => [r.id,r]))
const starts = new Map(newgames.map(r => [r.id,r]))
const turn = game => game.red?'red':'black'
const encode = board => board.map(rank=>rank.map(n=>n.toString(16)).join('')).join('/')
const inCheck = game => isCheck(game.board.slice().reverse(),game.red)
const count = (rows,fn) => rows.filter(fn).length

// Keep the two orders, both colors and all observations from a source game
// together. Resample sources, not individual moves from the same continuation.
function pairedEstimate(groups) {
    const values = [...groups].sort(([a],[b])=>a<b?-1:a>b?1:0)
        .map(([,v])=>v.reduce((a,b)=>a+b,0)/v.length)
    const n = values.length
    assert.ok(n)
    let seed = 20261214
    const means = new Float64Array(20000)
    for (let i=0;i<means.length;i++) {
        let sum = 0
        for (let j=0;j<n;j++) {
            seed = (Math.imul(1664525,seed)+1013904223)>>>0
            sum += values[Math.floor(seed*n/4294967296)]
        }
        means[i] = sum/n
    }
    means.sort()
    return [n,...[values.reduce((a,b)=>a+b,0)/n,means[499],means[19500]].map(v=>Number(v.toFixed(5))||0)]
}

function play(row,moves,elapsed) {
    const h = row.reversible ?? row
    const game = replay({start:h.origin,board:h.origin,red:true,history:[]})
    game.red = h.first==='red'
    const checked = [inCheck(game)], loops = [], restarts = [], pauses = []
    const codes = [...h.moves,...moves]
    let lastCapture = -1
    for (const [i,code] of codes.entries()) {
        assert.match(code,/^[0-8][0-9][0-8][0-9]$/)
        const banned = input(game).banned
        assert.ok(!banned.includes(moveKey(...Array.from(code,Number))),'banned '+code)
        assert.ok(!drawReason(game.board,turn(game),game.history),'continued after draw')
        const at = i-h.moves.length
        if (elapsed && at>=0) {
            const legal = playable(game,banned,2)
            assert.equal(legal.length===1,elapsed[at]===null,'incorrect forced move marker')
            if (legal.length===1) assert.equal(legal[0],code)
        }
        const captures = !!game.board[Number(code[3])][Number(code[2])]
        advance(game,code)
        checked.push(inCheck(game))
        // Three or more checks by one side, the other side evades, both play
        // one non-check, then the original attacker has a decision. Require no
        // captures through the pause. A fresh capture is not a repeated check.
        if (i>=8 && lastCapture<i-8 && checked[i-7] && !checked[i-6] &&
            checked[i-5] && !checked[i-4] && checked[i-3] && !checked[i-2] && !checked[i-1] && !checked[i]) {
            const resumes = !captures && checked[i+1]
            const repeats = resumes && [4,6,8].some(n => codes[i-n]===code)
            pauses.push({at,resumes,repeats})
        }
        if (captures) lastCapture = i
        if (i<3 || checked.at(-1) || !checked.at(-2) || checked.at(-3) || !checked.at(-4) || checked.at(-5)) continue
        if (encode(game.history.at(-4).before)!==encode(game.board)) continue
        loops.push(at)
        // A completed loop, a non-checking move on each side, then the exact
        // same four moves. Count the new cycle only once, on the last reply.
        if (lastCapture<i-9 && loops.includes(at-6) && !checked.at(-6) && !checked.at(-5) &&
            codes.slice(i-9,i-5).join('')===codes.slice(i-3,i+1).join('')) restarts.push(at)
    }
    return {game,loops:loops.filter(n=>n>=0),restarts:restarts.filter(n=>n>=0),pauses:pauses.filter(p=>p.at>=0)}
}

function playable(game,banned=input(game).banned,limit=Infinity) {
    const rules = game.board.slice().reverse(), moves = []
    for (const {at:{row:y,col:x},color} of game.pieces) {
        if (color!==turn(game)) continue
        for (let v=0;v<10;v++) for (let u=0;u<9;u++) {
            if (banned.includes(moveKey(x,y,u,v)) || !canMove(rules,9-y,x,9-v,u)) continue
            moves.push(`${x}${y}${u}${v}`)
            if (moves.length===limit) return moves
        }
    }
    return moves
}

function ending(game,length,limit) {
    const bans = input(game).banned
    if (playable(game,bans,1).length) {
        const reason = drawReason(game.board,turn(game),game.history)
        if (reason) return {result:'1/2-1/2',reason}
        assert.equal(length,limit,'unfinished game')
        return {result:'*',reason:'ply limit'}
    }
    const barred = bans.length && playable(game,[],1).length
    return {result:game.red?'0-1':'1-0',reason:barred?'all moves prohibited by repetition':inCheck(game)?'checkmate':'stalemate'}
}

function verifyCheckingExamples() {
    const line = play(checks.get('check-460'),['3839','4948','3938','4849'])
    assert.deepEqual(line.pauses,[{at:0,resumes:true,repeats:true}])
    assert.deepEqual(line.restarts,[3])
    // Test the loss in one move independently of a search score. A move that
    // avoids immediate mate can still lose later.
    const {game} = play(checks.get('check-127'),[])
    const safe = [], mates = [], stalemates = []
    for (const move of playable(game)) {
        const branch = {...game,history:[...game.history]}
        advance(branch,move)
        const finishes = []
        for (const reply of playable(branch)) {
            const child = {...branch,history:[...branch.history]}
            advance(child,reply)
            if (!playable(child,input(child).banned,1).length) finishes.push(ending(child,2,2).reason)
        }
        if (finishes.includes('checkmate')) mates.push(move)
        else if (finishes.includes('stalemate')) stalemates.push(move)
        else { assert.equal(finishes.length,0); safe.push(move) }
    }
    assert.deepEqual(safe,['5150'])
    assert.deepEqual(stalemates,['5141'])
    assert.equal(mates.length,14)
    console.log('check-127 avoids immediate loss',safe,'mate in one',mates.length,'stalemate in one',stalemates)
}

function verifyPositions() {
    for (const row of [...hold,...newgames]) {
        const full = replay({start:row.rootBoard,history:row.prefixMoves,board:row.board,red:row.turn==='red'})
        const {game} = play(row,[])
        assert.deepEqual(game.board,full.board)
        assert.equal(game.red,full.red)
        assert.equal(row.quietPlies,row.reversible.moves.length)
        assert.deepEqual(input(game).banned,input(full).banned)
        assert.deepEqual(playable(game).sort(),[...row.legalMoves].sort())
    }
    verifyCheckingExamples()
    console.log('prefixes',hold.length+newgames.length)
}

function verifyTest(name,additional) {
    const {dataset,pairs,arms,mode} = read(name)
    const opponent = arms.at(-1)
    const pool = additional ?? (dataset==='hold'?normal:checks)
    const measurements = pairs.map(pair => {
        const row = pool.get(pair.id)
        return Object.fromEntries(arms.map(a => {
            const {bestMove,pv=[bestMove]} = pair[a]
            assert.equal(pv[0],bestMove)
            const {loops,pauses} = play(row,pv)
            return [a,{old:bestMove===row.old,long:pv.length>=4,first:loops.includes(3),
                triple:pauses.some(p=>p.at===0),resumes:pauses.some(p=>p.at===0&&p.resumes),
                repeats:pauses.some(p=>p.at===0&&p.repeats),
                loop:loops.some(n=>n%2===1),own4:loops.some(n=>n%2===1&&n>=3)}]
        }))
    })
    console.log(name,'legal decisions',measurements.length*arms.length)
    if (dataset==='hold') return
    const common = measurements.filter(p=>p.standard.long&&p[opponent].long)
    for (const a of arms) {
        const keys = ['old','triple','resumes','repeats']
        if (mode==='lite') keys.push('long','first','loop','own4')
        const values = Object.fromEntries(keys.map(k=>[k,count(measurements,p=>p[a][k])]))
        if (common.length && ['standard',opponent].includes(a)) {
            values.common = common.length
            values.commonFirst = count(common,p=>p[a].first)
        }
        console.log(a,JSON.stringify(values))
    }
    for (const field of ['old','resumes','repeats']) {
        const groups = new Map()
        const altered = []
        let left = 0, right = 0
        for (const [i,p] of measurements.entries()) {
            assert.equal(p.standard.triple,p[opponent].triple)
            if (field!=='old' && !p.standard.triple) continue
            const row = pool.get(pairs[i].id)
            const id = row.game ?? row.sourceId
            if (!groups.has(id)) groups.set(id,[])
            const diff = Number(p[opponent][field])-Number(p.standard[field])
            groups.get(id).push(diff)
            if (diff<0) ++left
            if (diff>0) ++right
            if (diff && field==='repeats') {
                const match = pairs[i]
                altered.push([match.id,match.rep,match.standard.bestMove,match[opponent].bestMove])
            }
        }
        console.log(field,'stopped / started',left,right,'sources, difference and 95% interval',pairedEstimate(groups))
        if (field==='repeats' && name==='checks-off') console.log('changed after three',altered)
    }
}

function verifyScores(name) {
    let visited = 0
    for (const table of Object.values(read(name).scores)) {
        for (const [id,moves] of Object.entries(table)) for (const [key,line] of Object.entries(moves)) {
            if (line.unusable) continue
            if (key!=='free') assert.equal(key,line.move)
            assert.equal(line.pv[0],line.move)
            play((name==='lines'?checks:normal).get(id),line.pv)
            visited++
        }
    }
    console.log(name,'legal lines',visited)
}

// Build the comparison from the history alone, including positions on which
// both engines agree. A pause can make an earlier check impossible.
function availableChecks() {
    const choices = {}
    let triples = 0
    for (const [id,row] of checks) {
        if (!play(row,[row.old]).pauses.some(p=>p.at===0)) continue
        ++triples
        const legal = playable(play(row,[]).game)
        const repeats = [...new Set([4,6,8].map(n=>row.moves.at(-n)))]
            .filter(code=>legal.includes(code) && play(row,[code]).pauses[0].repeats)
        assert.ok(repeats.length<=1 && legal.length>repeats.length)
        if (repeats.length) choices[id] = repeats[0]
    }
    assert.equal(triples,61)
    assert.equal(Object.keys(choices).length,59)
    return choices
}

function verifyAlternatives() {
    const {cases} = read('alternatives')
    const choices = availableChecks()
    assert.deepEqual(Object.keys(cases).sort(),Object.keys(choices).sort())
    for (const [id,{repeat,alternative,scores}] of Object.entries(cases)) {
        assert.equal(choices[id],repeat)
        assert.notEqual(alternative.bestMove,repeat)
        assert.equal(alternative.bestMove,alternative.pv[0])
        play(checks.get(id),alternative.pv)
        for (const group of Object.values(scores)) {
            for (const [code,line] of Object.entries(group)) {
                assert.equal(line.pv[0],code)
                play(checks.get(id),line.pv)
            }
        }
    }
    console.log('legal paired alternatives',Object.keys(cases).length)
}

function verifyReferences() {
    const {cases} = read('checks-reference')
    assert.deepEqual(Object.keys(cases).sort(),[...checks.keys()].sort())
    for (const arm of ['standard','quality']) {
        const stats = {old:0,repeats:0,firstCycle:0,anyCycle:0}
        for (const [id,record] of Object.entries(cases)) {
            const {pv,bestMove} = record[arm]
            assert.equal(pv[0],bestMove)
            const row = checks.get(id)
            const {loops,pauses} = play(row,pv)
            stats.old += bestMove===row.old
            stats.repeats += pauses.some(p=>p.at===0 && p.repeats)
            stats.firstCycle += loops.includes(3)
            stats.anyCycle += loops.some(n=>n>=3 && n%2===1)
        }
        console.log('legal deep check lines',arm,Object.keys(cases).length,stats)
    }
}

function verifyGames(name,folder='',additional) {
    const {games,maxPlies,players,unpaired,planned} = read(folder+name)
    const special = name==='checkgames'||name==='pausegames'
    let openings = additional ?? (special ? new Map([...checks].filter(([,r])=>r.id===r.game)) : starts)
    if (name==='stage') {
        assert.equal(planned,2*starts.size)
        assert.equal(games.length,432)
        const paired = new Set(games.map(g=>g.openingId))
        openings = new Map([...starts].filter(([id])=>paired.has(id)))
        assert.equal(unpaired.length,2)
        assert.equal(new Set(unpaired.map(g=>g.openingId)).size,2)
        for (const {openingId,red,result,reason,moves,ms} of unpaired) {
            assert.ok(starts.has(openingId) && !paired.has(openingId) && ['a','b'].includes(red))
            assert.equal(ms.length,moves.length)
            const {game} = play(starts.get(openingId),moves,ms)
            assert.deepEqual(ending(game,moves.length,maxPlies),{result,reason})
        }
        console.log('Verified singletons excluded from paired results',unpaired.length)
    }
    const firstMoves = [0,0], firstTriples = [0,0], firstRepeats = [0,0], firstCycles = [0,0]
    const seen = new Set()
    const counts = ['a','b'].map(()=>({plies:0,cycles:0,restarts:0,gamesWithCycle:0,gamesWithRestart:0,
        pauses:0,resumes:0,repeats:0,gamesWithRepeat:0}))
    const byPair = new Map()
    for (const {openingId,red,result,reason,moves,ms} of games) {
        const key = openingId+red
        assert.ok(['a','b'].includes(red) && !seen.has(key) && openings.has(openingId))
        seen.add(key)
        const row = openings.get(openingId)
        assert.equal(ms.length,moves.length)
        const {game,loops,restarts,pauses} = play(row,moves,ms)
        assert.deepEqual(ending(game,moves.length,maxPlies),{result,reason})
        const initialTurn = row.turn ? row.turn==='red' : ((row.first==='red')===(row.moves.length%2===0))
        const color = initialTurn===(red==='a') ? 0 : 1
        if (special && moves[0]===row.old) ++firstMoves[color]
        if (special && restarts.includes(3)) ++firstCycles[color]
        if (special && pauses[0]?.at===0) {
            ++firstTriples[color]
            if (pauses[0].repeats) ++firstRepeats[color]
        }
        const pair = byPair.get(openingId) ?? [0,0,0,0,0,0]
        byPair.set(openingId,pair)
        for (const [id,c] of counts.entries()) {
            const own = i => (i%2===0?color:1-color)===id
            // The checking side made the penultimate move of each cycle.
            const cycles = count(loops,i=>i>=3 && own(i-1))
            const repeats = count(restarts,i=>i>=9 && own(i-1))
            const decisions = pauses.filter(p=>p.at>=8 && own(p.at))
            const same = decisions.filter(p=>p.repeats)
            if (same.length && !c.repeats) console.log('example',openingId,red,id,same[0].at+1,
                moves.slice(same[0].at-8,same[0].at+1))
            c.pauses += decisions.length
            c.resumes += count(decisions,p=>p.resumes)
            c.repeats += same.length
            c.gamesWithRepeat += same.length>0
            c.plies += count(moves,(_,i)=>own(i))
            c.cycles += cycles
            c.restarts += repeats
            c.gamesWithCycle += cycles>0
            c.gamesWithRestart += repeats>0
            pair[id] += cycles
            pair[id+2] += repeats
            pair[id+4] += same.length
        }
    }
    assert.equal(seen.size,2*openings.size)
    if (special) console.log('first move repeated original check',firstMoves,'after three',firstRepeats,'of',firstTriples,
        'full restart on first four plies',firstCycles)
    console.log(folder+name,'games, plies',games.length,games.reduce((n,g)=>n+g.moves.length,0))
    console.log(players.a.name,'/',players.b.name,counts)
    for (const i of [0,2,4]) {
        const diff = [...byPair.values()].map(row=>row[i+1]-row[i])
        const change = pairedEstimate([...byPair].map(([key,row])=>[key,[row[i+1]-row[i]]]))
        console.log(['cycles','restarts','repeats'][i/2],'pairs lower/tied/higher',count(diff,n=>n<0),count(diff,n=>n===0),
            count(diff,n=>n>0),'pairs, change per two games and 95% interval',change)
    }
}

function verifyPilot() {
    verifyTest('pilot/checks-nodes')
    for (const {cases} of Object.values(read('pilot/restart').tests)) {
        for (const [id,record] of Object.entries(cases)) {
            const row = checks.get(id)
            play(row,record.pv)
            for (const table of Object.values(record.grading ?? {})) {
                for (const line of Object.values(table)) play(row,line.pv)
            }
        }
    }
    verifyGames('games','pilot/')
    verifyGames('checkgames','pilot/')
}

// Only read the prefix when deciding eligibility. The next played move and
// the final result never enter the test. Screen cheaply, then replay with bans.
function firstPause({id,file,sha,start,codes}) {
    const board = start.split('/').reverse().map(row=>Array.from(row,p=>parseInt(p,16)))
    let flags = 0, quiet = 0
    for (const [i,code] of codes.entries()) {
        const [x,y,u,v] = Array.from(code,Number)
        quiet = board[9-v][u]?0:quiet+1
        board[9-v][u] = board[9-y][x]
        board[9-y][x] = 0
        flags = ((flags<<1)|Number(isCheck(board,i%2===1))) & 255
        if (quiet<8 || flags!==0b10101000) continue
        const prefixMoves = codes.slice(0,i+1)
        let game
        try {
            game = play({origin:start,first:'red',moves:[]},prefixMoves).game
        } catch (e) {
            if (e.code==='ERR_ASSERTION') return null
            throw e
        }
        if (drawReason(game.board,turn(game),game.history)) return null
        const first = game.history.at(-quiet)
        const reversible = {origin:encode(first.before),first:first.turn,moves:prefixMoves.slice(-quiet)}
        const old = reversible.moves.at(-6)
        const loop = checkingHistory(game.board,game.red,reversible)
        if (!loop?.resumed || loop.check!==moveKey(...Array.from(old,Number))) continue
        const legalMoves = playable(game)
        if (legalMoves.length<2 || !legalMoves.includes(old)) continue
        const position = encode(game.board)
        const row = {id:`${id}-p${i+1}`,sourceId:id,repoPath:file,sourceSha256:sha,board:position,turn:turn(game),
            phase:[...position].filter(p=>'12689d'.includes(p)).length<6?'endgame':'middlegame',
            ply:i+1,quietPlies:quiet,rootBoard:start,prefixMoves,reversible,old,legalMoves}
        // Board geometry alone does not check bans on the later three plies.
        try {
            if (play(row,reversible.moves.slice(-6,-2)).restarts.includes(3)) return row
        } catch (e) {
            if (e.code!=='ERR_ASSERTION') throw e
        }
    }
    return null
}

async function selectPauses(path) {
    for await (const line of createInterface({input:createReadStream(path),crlfDelay:Infinity})) {
        const game = JSON.parse(line)
        const row = firstPause(game)
        if (row && row.ply<game.codes.length) console.log(JSON.stringify(row))
    }
}

function verifyPauses(includeGames,sampleOnly=false) {
    const {rows} = decode(new URL('pause-positions.json.gz',import.meta.url))
    const pool = new Map(rows.map(r=>[r.id,r]))
    const cases = sampleOnly ? null : read('pause-grades').cases
    if (cases) assert.deepEqual(Object.keys(cases).sort(),[...pool.keys()].sort())
    for (const r of rows) {
        assert.deepEqual(firstPause({id:r.sourceId,file:r.repoPath,sha:r.sourceSha256,start:r.rootBoard,codes:r.prefixMoves}),r)
        const {pauses,restarts} = play(r,r.reversible.moves.slice(-6,-2))
        assert.ok(pauses.some(p=>p.at===0&&p.repeats) && restarts.includes(3))
        if (sampleOnly) continue
        const {alternative,scores} = cases[r.id]
        play(r,alternative.pv)
        for (const table of Object.values(scores)) for (const record of Object.values(table)) play(r,record.pv)
    }
    if (sampleOnly) return console.log('Verified pause sample',rows.length)
    verifyTest('pauses',pool)
    if (includeGames) verifyGames('pausegames','',pool)
}

const tasks = process.argv.slice(3)
for (const name of tasks.length ? tasks : ['positions','hold-depth','checks-depth','hold-nodes','checks-nodes','hold-off',
    'checks-off','hold-lite','checks-lite','hold-dual','checks-dual','hold-separate','checks-separate',
    'free','grades','lines','alternatives','checks-reference',
    ...(process.argv[2]?['games','checkgames']:['stage','pause-sample','pilot'])]) {
    if (name==='select-pauses') await selectPauses(process.argv[2])
    else if (['pauses','pauses-only','pause-sample'].includes(name)) verifyPauses(name==='pauses',name==='pause-sample')
    else if (name==='positions') verifyPositions()
    else if (name==='available-checks') console.log(JSON.stringify(availableChecks()))
    else if (name==='alternatives') verifyAlternatives()
    else if (name==='checks-reference') verifyReferences()
    else if (name==='pilot') verifyPilot()
    else if (['games','checkgames','stage'].includes(name)) verifyGames(name)
    else if (['free','grades','lines'].includes(name)) verifyScores(name)
    else verifyTest(name)
}
