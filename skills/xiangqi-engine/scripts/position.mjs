import {readFile} from 'node:fs/promises';
import {advance} from '../../../scripts/strength-replay.mjs';
import {INITIAL_RED_BOTTOM_BOARD, moveToString} from '../../../src/xiangqi/engine/chess-ai.js';
import {canMove, isCheck} from '../../../src/xiangqi/engine/ChessPieceRule.js';
import {drawReason, reversibleHistory} from '../../../src/xiangqi/engine/draw.js';
import {moveKey, repetitionBans} from '../../../src/xiangqi/engine/repetition.js';
import {parseRecordText, readFen, recordLine, writeFen} from '../../../src/xiangqi/recordFormat.ts';
import {decodeSetup, validateSetup} from '../../../src/xiangqi/setup.ts';

const files = 'ABCDEFGHI';
const numerals = '〇一二三四五六七八九';
const encodeBoard = board => board.map(row => row.map(id => id.toString(16)).join('')).join('/');
const opening = encodeBoard(INITIAL_RED_BOTTOM_BOARD);
const side = state => state.red ? 'red' : 'black';

function fenClock(fen) {
  if (!fen) return 0;
  const fields = fen.trim().split(/\s+/);
  if (fields.length > 6 || (fields[4] !== undefined && !/^\d+$/.test(fields[4]))) throw Error('FEN 半回合计数无效');
  const quiet = Number(fields[4] ?? 0);
  if (!Number.isSafeInteger(quiet)) throw Error('FEN 半回合计数无效');
  return quiet;
}

function setup(board, first, fen, headers, annotations) {
  const pieces = decodeSetup(board);
  validateSetup(pieces, first);
  const round = fen ? readFen(fen).round : 1;
  const quietPlies = fenClock(fen);
  return {
    board:board.split('/').map(row => [...row].map(id => parseInt(id,16))), pieces,
    red:first === 'red', history:[], quietPlies, round, headers, annotations,
    initial:{board, first, fen, round, quietPlies},
  };
}

// The record format also represents edited diagrams that skip a turn. The app
// discards continuous repetition history at that boundary.
function setTurn(state, turn) {
  if (turn !== 'red' && turn !== 'black') throw Error('棋谱行棋方无效');
  if (side(state) === turn) return;
  if (!state.red) state.round++;
  state.red = turn === 'red';
  state.quietPlies = 0;
}

function pushMove(state, code) {
  if (!state.pieces.some(p => p.color===side(state) && p.kind==='king')) throw Error('行棋方缺少将帅');
  const [, , x, y] = [...code].map(Number);
  const captured = state.board[y][x] !== 0;
  const blackMoved = !state.red;
  advance(state, code);
  state.quietPlies = captured ? 0 : state.quietPlies + 1;
  if (blackMoved) state.round++;
}

export async function loadPosition({fen,record,line=0,ply} = {}) {
  if (record === undefined) {
    if (fen === undefined) return setup(opening,'red');
    const {board,side:first} = readFen(fen);
    return setup(board,first,fen);
  }
  const parsed = parseRecordText(await readFile(record,'utf8'));
  if (!Number.isInteger(line) || line < 0) throw Error('线路编号无效');
  const data = recordLine(parsed, line-1);
  const end = ply ?? data.moves.length;
  if (!Number.isInteger(end) || end < 0 || end > data.moves.length) throw Error('指定手数超出该线路范围');
  const first = data.initialTurn ?? data.moves[0]?.[0] ?? data.turn;
  if (first !== 'red' && first !== 'black') throw Error('起局先行方无效');
  const state = setup(data.setup ?? opening,first,data.pgnHeaders?.FEN,data.pgnHeaders,
    Object.fromEntries(Object.entries(data.annotations ?? {}).filter(([n]) => Number(n) <= end)));
  for (let index=0; index<end; index++) {
    const entry = data.moves[index];
    if (!Array.isArray(entry) || entry.length !== 5 || !['red','black'].includes(entry[0]) ||
      !entry.slice(1).every((n,i) => Number.isInteger(n) && n>=0 && n<=(i%2 ? 9 : 8))) {
      throw Error(`第 ${index+1} 手格式无效`);
    }
    setTurn(state,entry[0]);
    try {pushMove(state,entry.slice(1).join(''));}
    catch {throw Error(`第 ${index+1} 手不符合棋盘走法`);}
  }
  setTurn(state, data.moves[end]?.[0] ?? data.turn);
  if (end===data.moves.length && data.result && data.result!=='*') state.recordedResult=data.result;
  return state;
}

function chineseMoveName(state, fx, fy, tx, ty) {
  const piece = state.board[fy][fx];
  const plain = moveToString({fx,fy,tx,ty,piece}).replace('車','车');
  const rows = state.board.flatMap((rank,y) => rank[fx] === piece ? [y] : []);
  if (!state.red) rows.reverse();
  let name = plain;
  if (rows.length > 1) {
    const i = rows.indexOf(fy);
    const prefix = i===0 ? '前' : i===rows.length-1 ? '后' : rows.length===3 ? '中' : '';
    if (prefix) name = prefix + plain[0] + plain.slice(2);
  }
  if (state.red) name = name.replace(/\d/g, digit => numerals[Number(digit)]);
  return name;
}

export function lastPlayedMove(state) {
  const step = state.history.at(-1);
  if (!step) return null;
  const {from, to} = step.move;
  const name = chineseMoveName({board:step.before, red:step.turn==='red'}, from.col, from.row, to.col, to.row);
  return {from, to, name};
}

export function inspectPosition(state) {
  const {board, history, pieces, quietPlies} = state;
  const turn = side(state);
  const rules = board.slice().reverse();
  const check = isCheck(rules,state.red);
  const bans = repetitionBans(history,pieces,board,turn);
  const legal = [], forbidden = [];
  const hasKing = pieces.some(p => p.color===turn && p.kind==='king');
  for (const piece of pieces) {
    if (!hasKing || piece.color!==turn) continue;
    const {col:fx,row:fy} = piece.at;
    for (let ty=0; ty<10; ty++) for (let tx=0; tx<9; tx++) {
      if (!canMove(rules,9-fy,fx,9-ty,tx)) continue;
      const code = ''+fx+fy+tx+ty;
      if (bans.has(moveKey(fx,fy,tx,ty))) {forbidden.push(code);continue;}
      legal.push({code,iccs:`${files[fx]}${9-fy}-${files[tx]}${9-ty}`,name:chineseMoveName(state,fx,fy,tx,ty)});
    }
  }
  let terminal = null;
  if (!legal.length) {
    const reason = !hasKing ? '将帅已被吃' : forbidden.length ? '重复禁着后无合法着法' : check ? '将死' : '困毙';
    terminal = {result:state.red?'0-1':'1-0', reason};
  } else {
    const reason = drawReason(board,turn,history) ?? (quietPlies >= 60 ? '60 non-capture plies' : null);
    if (reason) terminal = {result:'1/2-1/2', reason};
  }
  // A resignation or agreed draw ends the recorded game even when there are
  // legal replies on its final board. Earlier plies and variations stand alone.
  if (state.recordedResult && state.recordedResult !== terminal?.result) {
    terminal = {result:state.recordedResult, reason:'棋谱已记载终局结果'};
  }
  return {board,turn,ply:history.length,fen:writeFen(encodeBoard(board),turn,state.round,quietPlies),
    check,terminal,legal:terminal?[]:legal,bans:forbidden,quietPlies,reversible:reversibleHistory(board,turn,history),
    historyScope:state.initial.fen || state.initial.board!==opening || state.initial.first!=='red' ?
      '仅知道给定起局以来的着法，之前的重复历史未知' : '从标准开局起的完整历史'};
}

function normalize(text) {
  return text.normalize('NFKC').replace(/[一二三四五六七八九]/g, c => String(numerals.indexOf(c)))
    .replace(/[車俥]/g,'车').replace(/[馬傌]/g,'马').replace('砲','炮').replace('進','进')
    .replace('後','后').replace('將','将').replace('帥','帅').replace(/[-\s]/g,'').toLowerCase();
}

export function playMove(state, input) {
  const {legal,terminal} = inspectPosition(state);
  if (terminal) throw Error(`棋局已结束：${terminal.reason}`);
  const text = normalize(input);
  const matches = legal.filter(move => {
    if (move.code === text || normalize(move.iccs) === text || normalize(move.name) === text) return true;
    const [fx,fy,tx,ty] = [...move.code].map(Number);
    return normalize(moveToString({fx,fy,tx,ty,piece:state.board[fy][fx]})) === text;
  });
  if (!matches.length) throw Error(`非法或无法识别的着法「${input}」，请用 legal 查看当前合法着法`);
  if (matches.length>1) throw Error(`「${input}」对应多着，请指定 ICCS：${matches.map(m=>m.iccs).join('、')}`);
  const next = {...state,history:[...state.history]};
  pushMove(next,matches[0].code);
  return {state:next,move:matches[0]};
}

export function toGameRecord(state) {
  const {initial,history} = state;
  const custom = initial.board !== opening || initial.first !== 'red' || !!initial.fen;
  const moves = history.map(({turn,move:{from,to}}) => [turn,from.col,from.row,to.col,to.row]);
  const result = inspectPosition(state).terminal?.result ?? '*';
  const headers = {...state.headers,Result:result};
  if (custom) {
    headers.SetUp = '1';
    headers.FEN = writeFen(initial.board,initial.first,initial.round,initial.quietPlies);
  }
  return {format:'xiangqi-record',version:1,initialTurn:initial.first,turn:side(state),cursor:moves.length,
    moves,result,pgnHeaders:headers,annotations:state.annotations,...(custom?{setup:initial.board}:{})};
}
