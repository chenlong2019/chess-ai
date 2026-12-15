// Run with Node 24. The optional --engine path re-searches the 128 cases at depth 8.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { advance, input, replay } from '../../../scripts/strength-replay.mjs'
import { canMove, isCheck } from '../../../src/xiangqi/engine/ChessPieceRule.js'
import { drawReason } from '../../../src/xiangqi/engine/draw.js'
import { checkingHistory, moveKey } from '../../../src/xiangqi/engine/repetition.js'

const read = name => JSON.parse(gunzipSync(readFileSync(new URL(name + '.json.gz', import.meta.url))))
const data = read('checks'), matches = read('games')
const cases = new Map(data.cases.map(t => [t.id, t]))
const triples = new Set()
const sum = (rows, fn) => rows.reduce((n, row) => n + Number(fn(row)), 0)
const turn = game => game.red ? 'red' : 'black'
const encode = board => board.map(row => row.map(p => p.toString(16)).join('')).join('/')
const opposite = seat => seat === 'a' ? 'b' : 'a'
const pct = x => (100 * x).toFixed(2) + '%'

// Replay from the last capture so a cycle crossing the root is visible. Count a
// loop only on the reply that restores the whole board, including side to move.
function play({origin, first}, prefix, continuation = []) {
    const game = replay({start:origin, board:origin, red:true, history:[]})
    game.red = first === 'red'
    const all = []
    for (const code of [...prefix, ...continuation]) {
        const [x, y, u, v] = Array.from(code, Number)
        assert.match(code, /^[0-8][0-9][0-8][0-9]$/)
        assert.ok(!input(game).banned.includes(moveKey(x,y,u,v)), 'prohibited ' + code)
        assert.ok(!drawReason(game.board, turn(game), game.history), 'continued after draw')
        const red = game.red, capture = !!game.board[v][u]
        advance(game, code)
        const check = isCheck(game.board.slice().reverse(), game.red)
        const loop = !check && all.at(-1)?.check && !all.at(-2)?.check && all.at(-3)?.check &&
            encode(game.history.at(-4).before) === encode(game.board)
        const restart = check && !capture && !all.at(-1)?.check && !all.at(-2)?.check &&
            all.at(-3)?.loop && all.at(-6)?.code === code
        const streak = check && !capture ? 1 + (all.at(-1)?.capture ? 0 : all.at(-2)?.streak ?? 0) : 0
        const triple = restart && all.at(-4).streak >= 3 && !all.at(-1).capture && !all.at(-2).capture
        all.push({code, red, check, capture, streak, loop:!!loop, restart:!!restart, triple:!!triple})
    }
    return {game, steps:all.slice(prefix.length), previousStreak:all[prefix.length-4]?.streak ?? 0}
}

function measurements(name, rows) {
    const seen = new Set()
    const values = rows.map(row => {
        const {i, offset = 0, round = 0, pv, move, nodes, loopNodes, verify, branch = 0} = row
        const t = cases.get(i), prefix = t.moves.slice(0, t.moves.length - offset)
        const id = `${i}-${round}`
        assert.ok(!seen.has(id) && pv[0] === move && nodes >= verify + branch && (loopNodes ?? 0) <= nodes)
        seen.add(id)
        const {steps} = play(t, prefix, pv)
        const same = move === (offset ? t.moves.at(-offset) : t.old)
        const loop = steps.some((step, k) => k % 2 === 1 && step.loop)
        return {same, loop, first4:steps[3]?.loop ?? false, long:steps.length >= 4, triple:triples.has(i)}
    })
    assert.equal(rows.length, cases.size * (name.startsWith('time') ? 2 : 1))
    const count = key => sum(values, t => t[key])
    const total = key => sum(rows, t => t[key])
    const nodes = total('nodes'), verify = total('verify')
    const metrics = {same:count('same'), loop:count('loop'), first4:count('first4'), pv4:count('long'),
        depth:(total('depth') / rows.length).toFixed(2), nodes, verify}
    if ('loopNodes' in rows[0]) Object.assign(metrics, {loopNodes:total('loopNodes'), fraction:pct(total('loopNodes') / nodes)})
    if ('unique' in rows[0]) {
        assert.ok(rows.every(t => t.unique > 0 && t.unique <= t.nonNull && t.nonNull <= t.nodes))
        Object.assign(metrics, {unique:total('unique'), revisits:total('nonNull') - total('unique'), nullBranch:nodes - total('nonNull')})
    }
    if ('branch' in rows[0]) Object.assign(metrics, {branch:total('branch'), other:nodes - verify - total('branch'), changes:total('iterationChanges')})
    if (!rows[0].offset) {
        const subset = values.filter(v => v.triple)
        metrics.afterThree = {n:subset.length, same:sum(subset,v => v.same), loop:sum(subset,v => v.loop)}
    }
    console.log(name, JSON.stringify(metrics))
    return new Map(values.map((value, j) => [`${rows[j].i}-${rows[j].round ?? 0}`,value]))
}

function matchedLines(name, baseline, revised) {
    const common = [...baseline.keys()].filter(k => baseline.get(k).long && revised.get(k).long)
    console.log(name, 'both show four plies / original loops / challenger loops', common.length,
        sum(common,k => baseline.get(k).first4),sum(common,k => revised.get(k).first4))
}

function depthCosts(version) {
    const byCase = v => new Map(data.depth8[v].filter(r => !r.offset).map(r => [r.i,r]))
    const baseline = byCase('before'), challenger = byCase(version)
    const deltas = [...cases.values()].map(({id,old}) => {
        const a = baseline.get(id), b = challenger.get(id)
        return {change:b.nodes-a.nodes, left:a.move === old && b.move !== old, joined:a.move !== old && b.move === old}
    })
    const left = deltas.filter(r => r.left)
    console.log('Depth-8 costs', version, JSON.stringify({more:sum(deltas,r => r.change > 0),less:sum(deltas,r => r.change < 0),
        leftOldMove:left.length, newlyPlayedOldMove:sum(deltas,r => r.joined), leftAndMore:sum(left,r => r.change > 0),
        extraFromLeaving:sum(left,r => r.change), share:pct(sum(left,r => r.change) / sum(deltas,r => r.change))}))
}

function terminal(game, maxed) {
    const rules = game.board.slice().reverse(), banned = new Set(input(game).banned)
    let prohibited = false
    for (const {at:{row:y,col:x}, color} of game.pieces) {
        if (color !== turn(game)) continue
        for (let v=0; v<10; v++) for (let u=0; u<9; u++) {
            if (!canMove(rules,9-y,x,9-v,u)) continue
            if (banned.has(moveKey(x,y,u,v))) { prohibited = true; continue }
            const reason = drawReason(game.board, turn(game), game.history)
            if (reason) return {result:'1/2-1/2',reason}
            assert.ok(maxed, 'non-terminal game')
            return {result:'*', reason:'ply limit'}
        }
    }
    const reason = prohibited ? 'all moves prohibited by repetition' : isCheck(rules,game.red) ? 'checkmate' : 'stalemate'
    return {result:game.red ? '0-1' : '1-0',reason}
}

// A resample always includes both colors of a starting position together.
function interval(pairs) {
    let seed = 20261214
    const draws = Array.from({length:20000}, () => {
        let total = 0
        for (let j=0; j<pairs.length; j++) {
            seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
            total += pairs[Math.floor(seed * pairs.length / 2**32)]
        }
        return total / pairs.length
    }).sort((a,b) => a-b)
    return [pct(draws[499]), pct(draws[19500])]
}

// Under exchangeability, swapping the players in a whole pair reverses its
// signed margin. Compute the two-sided tail without treating the games as IID.
function pairedTest(pairs) {
    const margins = pairs.map(s => 4*s - 2).filter(Boolean)
    const observed = Math.abs(sum(margins, x => x))
    let probabilities = new Map([[0,1]])
    for (const delta of margins) {
        const next = new Map()
        for (const [lead, p] of probabilities) for (const score of [lead+delta, lead-delta]) {
            next.set(score, (next.get(score) ?? 0) + p/2)
        }
        probabilities = next
    }
    return sum([...probabilities], ([lead,p]) => Math.abs(lead) >= observed ? p : 0).toFixed(4)
}

function arena(name, group) {
    const scores = [], pairs = [], reasons = {}, tallies = {}
    const general = name.startsWith('general'), early = name.startsWith('early')
    assert.equal(group.pairs.length, general ? 144 : 80)
    assert.equal(new Set(group.pairs.map(t => t.id)).size, group.pairs.length)
    for (const seat of ['a','b']) tallies[seat] = {moves:0, loops:0, games:0, restarts:0, triples:0, fullTriples:0, fullLoops:0, firstSame:0}
    for (const pair of group.pairs) {
        const pairScores = []
        const sample = general ? null : cases.get(Number(pair.id.split('-')[1]))
        if (!general) {
            assert.equal(sample.game,sample.id)
            assert.equal(pair.origin, sample.origin)
            assert.equal(pair.first, sample.first)
            assert.deepEqual(pair.prefix, early ? sample.moves.slice(0,-6) : sample.moves)
        }
        for (const red of ['a','b']) {
            const {moves,result,reason} = pair[red]
            const {game,steps} = play(pair, pair.prefix, moves)
            assert.ok(moves.length <= group.maxPlies)
            assert.deepEqual(terminal(game, moves.length === group.maxPlies), {result,reason})
            reasons[reason] = (reasons[reason] ?? 0) + 1
            const winner = result === '1-0' ? red : result === '0-1' ? opposite(red) : null
            const score = result === '*' ? null : winner ? Number(winner === 'b') : 0.5
            scores.push(score)
            pairScores.push(score)
            const completed = new Set()
            for (const [j,step] of steps.entries()) {
                const seat = step.red ? red : opposite(red), mover = tallies[seat]
                mover.moves++
                if (step.restart) mover.restarts++
                if (step.triple) {
                    mover.triples++
                    if (j >= 8) mover.fullTriples++
                }
                if (!j && !general && !early && step.code === sample.old) mover.firstSame++
                // The second check and its reply must both be played in the match.
                if (j > 0 && step.loop) {
                    const checking = opposite(seat)
                    tallies[checking].loops++
                    if (j >= 3) tallies[checking].fullLoops++
                    completed.add(checking)
                }
            }
            for (const seat of completed) tallies[seat].games++
        }
        if (!pairScores.includes(null)) pairs.push((pairScores[0] + pairScores[1]) / 2)
    }
    console.log(name, group.b, JSON.stringify({wdl:[1,0.5,0,null].map(x => scores.filter(s => s === x).length),
        completePairs:pairs.length, score:pct(sum(pairs,x => x) / pairs.length), ci:interval(pairs), p:pairedTest(pairs),
        pairs:[1,0,-1].map(x => pairs.filter(p => Math.sign(p-0.5) === x).length), tallies, reasons}))
}

function rerun(exe, version = 'after') {
    assert.ok(['before','v1','after'].includes(version))
    for (const row of data.depth8[version].filter(t => !t.offset)) {
        const t = cases.get(row.i), {game} = play(t,t.moves)
        const args = ['search',encode(game.board),turn(game),'8','0','1','--fixed-depth','--reversible',
            [t.origin,t.first,t.moves.join('') || '-'].join(','),'--diagnostics','deep']
        const report = JSON.parse(execFileSync(exe,args,{env:{...process.env,CHESS_CPP_STABLE_ROOT:'1',CHESS_CPP_SKIP_ROOT_GRAPH:'1'}}))
        const {result,iterations,workers} = report
        assert.equal(sum(iterations,r => r.rootVerification.nodes),row.verify)
        assert.equal(sum(iterations,r => r.bestMoveChanged),row.iterationChanges)
        assert.equal(sum(workers[0].roots.filter(r => r.move === t.old),r => r.nodes),row.branch)
        assert.deepEqual([result.bestMove,result.score,result.nodes,result.pv,result.completedDepth],
            [row.move,row.score,row.nodes,row.pv,row.depth], 'depth 8 case ' + row.i)
    }
    console.log('Verified 128 depth-8 searches against', exe)
}

assert.equal(cases.size,128)
assert.equal(new Set(data.cases.map(t => t.game)).size,80)
const positions = new Set()
let reproducible = 0
for (const t of cases.values()) {
    const {game,previousStreak} = play(t,t.moves)
    if (previousStreak >= 3) triples.add(t.id)
    positions.add(encode(game.board))
    if (checkingHistory(game.board,game.red,t)?.resumed) reproducible++
    const [old] = play(t,t.moves,[t.old]).steps
    assert.ok(old.check && !old.capture)
}
console.log('Cases / distinct boards / reproducible cycles / three or more checks', cases.size, positions.size, reproducible, triples.size)
const lines = {}
for (const v of ['before','v1','after']) {
    lines[v] = measurements(`depth8 ${v}`, data.depth8[v].filter(r => !r.offset))
    for (const d of [2,4,6]) measurements(`depth8 ${v} -${d}`, data.depth8[v].filter(r => r.offset === d))
    lines[v+'Nodes'] = measurements('nodes ' + v, data.nodeLimit[v])
    if (v !== 'before') {
        matchedLines(`depth8 ${v}`, lines.before, lines[v])
        matchedLines(`nodes ${v}`, lines.beforeNodes, lines[v+'Nodes'])
        depthCosts(v)
    }
}
for (const [v,rows] of Object.entries(data.oneSecond)) {
    const results = ['before',v].map(arm => measurements(`time ${v} ${arm}`,
        rows.map(r => ({i:r.i,round:r.round,...r[arm]}))))
    matchedLines(`time ${v}`, ...results)
}
for (const row of data.followup) {
    const t = cases.get(row.i)
    assert.ok(row.nodes <= row.limit && row.move === row.pv[0])
    play(t,t.moves,row.pv)
    if (row.i === 130 && row.limit === 16777216) console.log('Case 130',row.v ?? 'restricted',row.move,row.depth,row.score)
}
const pairedGroups = [['first','check'], ['earlyFirst','early'], ['generalFirst','general']]
assert.deepEqual(Object.keys(matches).sort(), pairedGroups.flat().sort())
for (const [first, current] of pairedGroups) {
    const starts = name => matches[name].pairs.map(({id, origin, first, prefix, phase}) => ({id, origin, first, prefix, phase}))
    assert.deepEqual(starts(first), starts(current))
    assert.deepEqual([matches[first].a,matches[first].b,matches[current].a,matches[current].b], ['before','v1','before','after'])
    assert.deepEqual(matches[first].search, matches[current].search)
    assert.equal(matches[first].maxPlies, matches[current].maxPlies)
}
function compare(label, reference, challenger) {
    assert.equal(reference.length, challenger.length)
    const differences = {}
    for (const key of ['move','score','depth','nodes']) {
        differences[key] = reference.filter((r,i) => r[key] !== challenger[i][key]).length
    }
    console.log(label, reference.length, 'differences', JSON.stringify(differences), 'total nodes',
        sum(reference,r => r.nodes),sum(challenger,r => r.nodes))
}
assert.equal(data.b0.before.length,48)
assert.deepEqual(data.b0.before, data.b0.after)
assert.deepEqual(data.b0.before.map(r => r.id), data.b0.v1.map(r => r.id))
for (const v of ['v1','after']) compare('B0 ' + v, data.b0.before, data.b0[v])
for (const [group,rows] of Object.entries(data.general)) {
    const starts = new Map(matches.general.pairs.map(t => [t.id,t]))
    assert.equal(starts.size,144)
    assert.equal(rows.length,starts.size)
    assert.equal(new Set(rows.map(r => r.id)).size,starts.size)
    const versions = group === 'nodeLimit' ? ['v1','after'] : ['after']
    for (const row of rows) {
        const {id,before,after} = row
        const t = starts.get(id)
        for (const v of ['before',...versions]) {
            const r = row[v]
            assert.equal(r.pv[0], r.move)
            play(t,t.prefix,r.pv)
        }
        if (group === 'nodeLimit') {
            for (const k of ['move','pv','score','depth','nodes']) assert.deepEqual(before[k],after[k])
        } else if (before.move !== after.move) {
            assert.equal(after.returnChecks + after.closedCheckLoops + after.rootCheckPenalties,0)
            for (const arm of [before,after]) assert.equal(data.teacher[id][arm.move].move,arm.move)
        }
    }
    for (const v of versions) compare(`General ${group} ${v}`,rows.map(r => r.before),rows.map(r => r[v]))
}
for (const [name, group] of Object.entries(matches)) arena(name,group)
if (process.argv[2] === '--engine') rerun(process.argv[3],process.argv[4])
