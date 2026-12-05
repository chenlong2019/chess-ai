import assert from 'node:assert/strict'
import {positionHash} from '../src/xiangqi/engine/chess-ai.js'
import {canMove} from '../src/xiangqi/engine/ChessPieceRule.js'
import {repetitionBans} from '../src/xiangqi/engine/repetition.js'

const decode = s => s.split('/').map(row=>Array.from(row,p=>parseInt(p,16)))
export function replay(f) {
    let board=decode(f.start), pieces=[], red=true
    for(let y=0;y<10;y++) for(let x=0;x<9;x++) if(board[y][x])
        pieces.push({id:y*9+x,color:board[y][x]<8?'red':'black',at:{row:y,col:x}})
    const history=[]
    const game={board,pieces,red,history}
    for(const code of f.history) advance(game,code)
    assert.deepEqual(game.board,decode(f.board))
    assert.equal(game.red,f.red)
    return game
}

export function input(game) {
    const {board,pieces,red,history}=game
    return {board,history:history.map(h=>h.hash),banned:[...repetitionBans(history,pieces,board,red?'red':'black').keys()]}
}

export function advance(game,code) {
    let {board,pieces,red,history}=game
    const [fx,fy,tx,ty]=Array.from(code,Number)
    assert.equal(board[fy][fx]<8,red)
    assert.ok(canMove(board.slice().reverse(),9-fy,fx,9-ty,tx),code)
    const after=board.map(row=>row.slice())
    after[ty][tx]=board[fy][fx]
    after[fy][fx]=0
    const from={row:fy,col:fx}, to={row:ty,col:tx}
    history.push({before:board,after,pieces,turn:red?'red':'black',hash:positionHash(board,red),move:{from,to}})
    pieces=pieces.filter(p=>p.at.row!==ty||p.at.col!==tx)
        .map(p=>p.at.row===fy&&p.at.col===fx?{...p,at:to}:p)
    board=after
    red=!red
    Object.assign(game,{board,pieces,red})
}
