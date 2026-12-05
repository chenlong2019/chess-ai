import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {chineseChessAI,moveToString,rankMoves} from '../src/xiangqi/engine/chess-ai.js'
import {canMove} from '../src/xiangqi/engine/ChessPieceRule.js'
import {moveKey} from '../src/xiangqi/engine/repetition.js'

import {advance,input,replay} from './strength-replay.mjs'
function fromUci(uci) {
    const [,x,y,tx,ty]=/^([a-i])(10|[1-9])([a-i])(10|[1-9])$/.exec(uci)
    return [x.charCodeAt(0)-97,10-Number(y),tx.charCodeAt(0)-97,10-Number(ty)].join('')
}
for(const line of readFileSync(new URL('./strength-cases.jsonl',import.meta.url),'utf8').trim().split(/\r?\n/)){
    const f=JSON.parse(line)
    const {board,history,banned}=input(replay(f))
    // Validate both reference lines against the separate game-rules implementation.
    for(const reference of [f.top,f.actual]) {
        const continuation=replay(f)
        for(const uci of reference.pv) advance(continuation,fromUci(uci))
    }
    const quick=rankMoves(board,f.red,250,banned)
    const best=chineseChessAI(board,f.red,{timeLimit:4200,maxDepth:32,history,banned,aspiration:true,nullMove:true})
    const move=[best.fx,best.fy,best.tx,best.ty].join('')
    assert.ok(canMove(board.slice().reverse(),9-best.fy,best.fx,9-best.ty,best.tx))
    assert.ok(!banned.includes(moveKey(best.fx,best.fy,best.tx,best.ty)))
    const [fx,fy,tx,ty]=Array.from(f.played,Number)
    const name=moveToString({fx,fy,tx,ty,piece:board[fy][fx]})
    const referenceMove=fromUci(f.top.pv[0])
    const preferred=bestMoveName(referenceMove)
    function bestMoveName(code) {
        const [fx,fy,tx,ty]=Array.from(code,Number)
        return moveToString({fx,fy,tx,ty,piece:board[fy][fx]})
    }
    console.log(JSON.stringify({id:f.id,referenceMove,formalMatchesReference:move===referenceMove,
        quickMatchesReferenceName:quick[0]?.name===preferred,quick:quick[0],quickPlayed:quick.filter(m=>m.name===name),
        formal:{move,name:moveToString(best),depth:best.depth,score:best.score},historical:f.played}))
}