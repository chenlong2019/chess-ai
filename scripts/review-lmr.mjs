import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chineseChessAI, forcedWinDistance } from '../src/xiangqi/engine/chess-ai.js'
import { canMove } from '../src/xiangqi/engine/ChessPieceRule.js'

const fixtures = JSON.parse(readFileSync(new URL('./lmr-disagreements.json',import.meta.url)))
const groups = readFileSync(new URL('../docs/xiangqi-web-turns.jsonl',import.meta.url),'utf8').trim().split(/\r?\n/).map(JSON.parse)
for (const {file,ply,lmr,full} of fixtures) {
    const row = groups.find(g => g.file === file).rows.find(r => r.ply === ply)
    function review(code) {
        const board = row.board.split('/').map(rank => Array.from(rank,p => parseInt(p,16)))
        const [x,y,tx,ty] = Array.from(code,Number)
        assert.ok(canMove(board.slice().reverse(),9-y,x,9-ty,tx))
        board[ty][tx] = board[y][x]
        board[y][x] = 0
        const scores = []
        const reply = chineseChessAI(board,row.turn !== 'red',{book:false,lmr:false,nullMove:false,
            aspiration:true,timeLimit:4200,maxDepth:9,fullPv:true,onIteration:({depth,score})=>{
                scores[depth] = -score
            }})
        return {scores,reply:reply?.pv?.map(m=>[m.fx,m.fy,m.tx,m.ty].join('')),depth:reply.depth}
    }
    const a = review(lmr), b = review(full)
    const common = Math.min(a.depth,b.depth)
    assert.ok(common>=1)
    const gap = a.scores[common]-b.scores[common]
    console.log(JSON.stringify({file,ply,lmr,full,totalDepth:common+1,lmrScore:a.scores[common],fullScore:b.scores[common],
        gap,mate:[a,b].some(r=>forcedWinDistance(r.scores[common])!==null),a,b}))
}