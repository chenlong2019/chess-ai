import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chineseChessAI } from '../src/xiangqi/engine/chess-ai.js'

const groups = readFileSync(new URL('../docs/xiangqi-web-turns.jsonl', import.meta.url),'utf8')
    .trim().split(/\r?\n/).map(line => JSON.parse(line))
const variants = { baseline:{}, incremental:{fastEvaluation:true}, noLMR:{lmr:false}, noPVSnoLMR:{pvs:false,lmr:false} }
const ratio = (n,d) => d ? n/d : null
const samples = []
const options = {maxDepth:6,timeLimit:30000,book:false,aspiration:true,profile:true}
for (let pass=0; pass<3; pass++) {
    for (const {file,rows} of groups) for (const [index,row] of rows.entries()) {
        const board = row.board.split('/').map(rank => Array.from(rank, piece => parseInt(piece,16)))
        const order = Object.keys(variants)
        const shift = (pass+index)%order.length
        let reference
        for (const variant of [...order.slice(shift), ...order.slice(0,shift)]) {
            const result = chineseChessAI(board,row.turn==='red',{...options,...variants[variant]})
            const s = result.stats
            assert.equal(s.depth,options.maxDepth)
            const move = [result.fx,result.fy,result.tx,result.ty].join('')
            if (variant==='baseline' || variant==='incremental') {
                const sig = [move,result.score,s.nodes]
                if (reference) assert.deepEqual(sig,reference)
                reference = sig
            }
            assert.ok(s.qnodes<=s.nodes && s.lmrResearches<=s.lmrTrials && s.pvsResearches<=s.pvsTrials)
            const layers = s.iterations
            samples.push({file,ply:row.ply,pass,variant,move,score:result.score,...s,
                ebf:Math.sqrt(layers.at(-1).nodes/layers.at(-3).nodes)})
        }
    }
}
function summary(rows) {
    const sum = key => rows.reduce((total,r)=>total+r[key],0)
    const rate = (n,d) => ratio(sum(n),sum(d))
    return {runs:rows.length,nodes:sum('nodes')/rows.length,nps:1000*rate('nodes','elapsedMs'),
        depth:rows[0].depth,ebf:rows.map(r=>r.ebf).sort((a,b)=>a-b)[Math.floor(rows.length/2)],
        fcr:rate('firstCutoffs','betaCutoffs'),betaCut:rate('betaCutoffs','expandedNodes'),
        ttCut:rate('ttCutoffs','ttProbes'),ttHit:rate('ttHits','ttProbes'),
        lmrResearch:rate('lmrResearches','lmrTrials'),pvsResearch:rate('pvsResearches','pvsTrials'),
        qRatio:rate('qnodes','nodes'),evalMs:sum('evalMs')/rows.length,evalShare:rate('evalMs','elapsedMs'),
        ms:sum('elapsedMs')/rows.length,genShare:rate('moveGenMs','elapsedMs'),evalHit:rate('evalHits','evalCalls')}
}
const summaries=Object.fromEntries(Object.keys(variants).map(v=>[v,summary(samples.filter(s=>s.variant===v))]))
console.log(JSON.stringify({node:process.version,summaries,
    byOpening:groups.map(g=>({file:g.file,...summary(samples.filter(s=>s.file===g.file && s.variant==='baseline'))})),
    samples}))