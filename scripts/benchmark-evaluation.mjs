import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {chineseChessAI as current} from '../src/xiangqi/engine/chess-ai.js'

const {chineseChessAI:baseline} = await import(pathToFileURL(process.argv[2]))
const rows = readFileSync(new URL('../docs/xiangqi-web-turns.jsonl',import.meta.url),'utf8').trim().split(/\r?\n/).flatMap(line=>JSON.parse(line).rows)
const totals = {before:[],after:[]}
const parts = {}
for(let pass=0;pass<4;pass++){
    const times={before:0,after:0}
    for(const [i,row] of rows.entries()){
        const board=row.board.split('/').map(r=>Array.from(r,p=>parseInt(p,16)))
        let signature
        for(const name of (pass+i)%2 ? ['before','after']:['after','before']){
            const engine=name==='before'?baseline:current
            const start=performance.now()
            const m=engine(board,row.turn==='red',{book:false,maxDepth:6,timeLimit:30000,aspiration:true,profile:pass===0})
            times[name]+=performance.now()-start
            assert.equal(m.depth,6)
            const result=[m.fx,m.fy,m.tx,m.ty,m.score,m.finalindex]
            if(signature)assert.deepEqual(result,signature)
            signature=result
            if(pass===0 && name==='after'){
                for(const k of ['evalBuildMs','evalTacticsMs','evalMs']) parts[k]=(parts[k]??0)+m.stats[k]
            }
        }
    }
    if(pass)for(const name of ['before','after']) totals[name].push(times[name])
}
console.log(JSON.stringify({totals,parts}))