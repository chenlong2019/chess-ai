import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const fixtures = JSON.parse(readFileSync(new URL('./positions-v1.json', import.meta.url)))
const engine = process.argv[2] && process.argv[2] !== '-' ? await import(pathToFileURL(resolve(process.argv[2]))) :
    await import('../src/xiangqi/engine/chess-ai.js')
const options = JSON.parse(process.argv[3] ?? process.env.EFF_OPTIONS ?? '{}')
const decode = encoded => encoded.split('/').map(row => Array.from(row,c => parseInt(c,16)))
const median = values => values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)]
let detailedStats = false
const passes = []
const signatures = []
for (let pass = 0; pass < 3; pass++) {
    const stats = { ms:0, nodes:0, qnodes:0, timedDepth:0, positions:0, retries:0, sortMs:0, evalMs:0, genMs:0, ttMs:0, probes:0, hits:0, ttCuts:0, betaCuts:0, first:0, expanded:0 }
    for (const f of fixtures) {
        const b = decode(f.board), snapshot = structuredClone(b)
        const history = f.history.map(h => engine.positionHash(decode(h.board),h.red))
        const start = performance.now()
        const m = engine.chineseChessAI(b,f.red,{...options,maxDepth:3,timeLimit:5000,profile:true,history})
        stats.ms += performance.now()-start
        assert.deepEqual(b,snapshot)
        assert.equal(!!m,!!f.legal)
        if (!m) continue
        const move = [m.fx,m.fy,m.tx,m.ty].join('')
        assert.ok(f.legal.split(' ').includes(move),f.id)
        if (!pass) signatures.push([f.id,move,m.score,m.depth])
        else assert.deepEqual(signatures.find(s=>s[0]===f.id),[f.id,move,m.score,m.depth])
        stats.nodes += m.finalindex
        stats.qnodes += m.stats.qnodes
        stats.retries += m.stats.retries ?? 0
        stats.sortMs += m.stats.sortMs ?? 0
        stats.evalMs += m.stats.evalMs
        stats.genMs += m.stats.moveGenMs
        stats.ttMs += m.stats.ttMs ?? 0
        detailedStats = m.stats.ttProbes !== undefined
        stats.probes += m.stats.ttProbes ?? 0
        stats.hits += m.stats.ttHits
        stats.ttCuts += m.stats.ttCutoffs
        stats.betaCuts += m.stats.betaCutoffs
        stats.first += m.stats.firstCutoffs ?? 0
        stats.expanded += m.stats.expandedNodes ?? 0
        const timed = process.env.FIXED_ONLY ? null : engine.chineseChessAI(b,f.red,{...options,maxDepth:10,timeLimit:200,history})
        stats.timedDepth += timed?.depth ?? 0
        stats.positions++
    }
    stats.timedDepth /= stats.positions
    if (process.env.FIXED_ONLY) delete stats.timedDepth
    stats.nps = Math.round(1000*stats.nodes/stats.ms)
    stats.mainNps = Math.round((stats.nodes-stats.qnodes)*1000/stats.ms)
    stats.firstCutRate = stats.first / Math.max(1,stats.betaCuts)
    stats.betaCutRate = stats.betaCuts / Math.max(1,stats.expanded)
    stats.ttHitRate = stats.hits / Math.max(1,stats.probes)
    stats.ttCutRate = stats.ttCuts / Math.max(1,stats.probes)
    if (!detailedStats) {
        for (const key of ['probes','expanded','first','ttMs','sortMs','retries','firstCutRate','betaCutRate','ttHitRate','ttCutRate']) delete stats[key]
    }
    passes.push(stats)
}
console.log(JSON.stringify({node:process.version,count:fixtures.length,options,
    median:Object.fromEntries(Object.keys(passes[0]).map(k=>[k,median(passes.map(p=>p[k]))])),signatures}))
