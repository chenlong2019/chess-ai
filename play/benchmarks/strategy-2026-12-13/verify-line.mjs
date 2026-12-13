// Replay the teacher line with the game's actual prefix, including draw and repetition rules.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { advance, input, replay } from '../../../scripts/strength-replay.mjs';
import { drawReason } from '../../../src/xiangqi/engine/draw.js';
import { canMove, isCheck } from '../../../src/xiangqi/engine/ChessPieceRule.js';
import { moveKey } from '../../../src/xiangqi/engine/repetition.js';
import { exportPgn, parseRecordText } from '../../../src/xiangqi/recordFormat.ts';

const file = name => new URL(name, import.meta.url);
const read = name => JSON.parse(gunzipSync(readFileSync(file(name))));
const { learning, ...record } = read('match.json.gz').records[8];
const step = learning.timeline.find(t => t.ply === 254);
const key = `${learning.pairId}:${learning.red}:${step.ply}`;
const { pv, unit, value } = read('finish.json.gz').scores[key].free;
assert.equal(unit, 'mate');
assert.equal(value, 13);
assert.equal(record.initialTurn, 'red');
const game = replay({ start: record.setup, red: true, history: [], board: record.setup });
const moves = [];
const code = ([side, ...coords]) => coords.join('');
const prefix = record.moves.slice(0, step.ply - 1).map(code);
for (const m of [...prefix, ...pv]) {
    const side = game.red ? 'red' : 'black';
    assert.ok(!drawReason(game.board, side, game.history, true));
    const coords = Array.from(m, Number);
    assert.ok(!input(game).banned.includes(moveKey(...coords)));
    advance(game, m);
    moves.push([side, ...coords]);
}
assert.ok(game.red);
const board = game.board.slice().reverse();
const forbidden = new Set(input(game).banned);
for (const { at, color } of game.pieces) {
    if (color !== 'red') continue;
    for (let y = 0; y < 10; ++y) for (let x = 0; x < 9; ++x) {
        if (forbidden.has(moveKey(at.col, at.row, x, y))) continue;
        assert.ok(!canMove(board, 9-at.row, at.col, 9-y, x));
    }
}
const end = isCheck(board, true) ? 'checkmate' : 'stalemate';
const start = moves.findIndex((m, i) => code(m) !== code(record.moves[i])) + 1;
assert.deepEqual([start, moves.length, end], [256, 278, 'stalemate']);
console.log('05-A', start, 'first divergence, last ply', moves.length, end);
const annotations = { [start]: `Fairy-Stockfish 8M 对照变化，从第 ${start} 手起与实战不同。`, [moves.length]: '黑方困毙红方' };
const variation = { ...record, moves, annotations, turn: 'red', result: '0-1', cursor: moves.length };
const pgn = exportPgn(JSON.stringify(variation), '05-A / Fairy-Stockfish variation');
assert.deepEqual(parseRecordText(pgn).moves, moves);
writeFileSync(file('05-a-variation.pgn'), pgn);
