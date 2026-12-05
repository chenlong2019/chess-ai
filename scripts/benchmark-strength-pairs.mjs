import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import * as current from '../src/xiangqi/engine/chess-ai.js'
import {moveKey} from '../src/xiangqi/engine/repetition.js'
import {advance,input,replay} from './strength-replay.mjs'

const old=await import(pathToFileURL(resolve(process.argv[2])))
const budget=Number(process.argv[3]??200)
assert.ok(Number.isInteger(budget) && budget>=50 && budget<=4200)
const fixtures=readFileSync(new URL('./strength-cases.jsonl',import.meta.url),'utf8').trim().split(/\r?\n/).map(JSON.parse)
const starts=process.argv.length>4?process.argv.slice(4):['opening-4-9','opening-0-3','loss-62']
for(const id of starts){
    const f=fixtures.find(f=>f.id===id)
    assert.ok(f,id)
    for(const newRed of [true,false]){
        const game=replay(f),moves=[]
        let outcome='undecided',finish='120-ply limit',maxMs=0
        for(let ply=0;ply<=120;ply++){
            const {board,banned,history}=input(game)
            const red=game.red
            const key=current.positionHash(board,red)
            const engine=red===newRed?current:old
            const engineHistory=engine===current?history:game.history.map(step=>old.positionHash(step.before,step.turn==='red'))
            const start=performance.now()
            const m=engine.chineseChessAI(board,red,{maxDepth:32,timeLimit:budget,history:engineHistory,banned,nullMove:true,aspiration:budget>=3000})
            maxMs=Math.max(maxMs,performance.now()-start)
            if(!m){outcome=red===newRed?'loss':'win';finish='no legal move';break}
            if(history.filter(h=>h===key).length>=2 && !banned.length){
                outcome='draw';finish='benchmark threefold';break
            }
            if(ply===120)break
            assert.ok(!banned.includes(moveKey(m.fx,m.fy,m.tx,m.ty)))
            const code=[m.fx,m.fy,m.tx,m.ty].join('')
            advance(game,code)
            moves.push(code)
        }
        console.log(JSON.stringify({id,newRed,budget,outcome,finish,maxMs:Math.round(maxMs),plies:moves.length,moves}))
    }
}