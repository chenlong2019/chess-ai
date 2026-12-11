// Independent rules oracle for the frozen cannon-screen experiment.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { advance, input } from '../../../scripts/strength-replay.mjs';
import { decodeSetup } from '../../../src/xiangqi/setup.ts';
import { canMove, isCheck } from '../../../src/xiangqi/engine/ChessPieceRule.js';

function* legal(board, red, quietOnly = false) {
    for (let from = 0; from < 90; from++) {
        const r = Math.floor(from / 9), c = from % 9, piece = board[r][c];
        if (!piece || (piece <= 7) !== red) continue;
        for (let to = 0; to < 90; to++) {
            const y = Math.floor(to / 9), x = to % 9, target = board[y][x];
            if (target === 5 || target === 12 || (quietOnly && target)) continue;
            if (canMove(board, r, c, y, x)) yield {r, c, y, x};
        }
    }
}

// Walk from the enemy king towards each stationary friendly cannon on the
// resulting board. The sole intervening piece must be the move's destination.
function suppliesScreen(board, king, move, red) {
    for (const [dr, dc] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
        let sawScreen = false;
        for (let r = king[0] + dr, c = king[1] + dc;
             r >= 0 && r < 10 && c >= 0 && c < 9; r += dr, c += dc) {
            if (!board[r][c]) continue;
            if (!sawScreen) {
                if (r !== move.y || c !== move.x) break;
                sawScreen = true;
                continue;
            }
            if (board[r][c] === (red ? 6 : 13)) {
                // A piece already between the king and this cannon could slide
                // along their rank/file, leaving the existing screen in place.
                const distance = dr * (move.r - king[0]) + dc * (move.c - king[1]);
                const onRay = dr ? move.c === king[1] : move.r === king[0];
                if (!onRay || distance <= 0 || distance >= Math.abs(r-king[0]) + Math.abs(c-king[1])) return true;
            }
            break;
        }
    }
    return false;
}

const code = ({r,c,y,x}) => [c,9-r,x,9-y].join('');
const decode = encoded => encoded.split('/').map(row => Array.from(row, p => parseInt(p, 16)));
function inspect({board: encoded, turn, reversible}) {
    const {origin, first, moves} = reversible ?? {origin:encoded, first:turn, moves:[]};
    const game = {board:decode(origin), pieces:decodeSetup(origin), red:first === 'red', history:[]};
    for (const move of moves) advance(game, move);
    assert.deepEqual(game.board, decode(encoded));
    const red = turn === 'red';
    assert.equal(game.red, red);
    const prohibited = input(game).banned.map(key => {
        const from = Math.floor(key / 90), to = key % 90;
        return [from % 9, Math.floor(from / 9), to % 9, Math.floor(to / 9)].join('');
    });
    const board = [...game.board].reverse();
    if (isCheck(board, red)) return {inCheck: true, prohibited};
    const kingSquare = board.flat().indexOf(red ? 12 : 5);
    const king = [Math.floor(kingSquare/9), kingSquare%9];
    const screenMates = [], otherQuietMates = [], escapes = {};
    for (const move of legal(board, red, true)) {
        const {r,c,y,x} = move;
        const next = board.map(row => [...row]);
        next[y][x] = next[r][c];
        next[r][c] = 0;
        if (!isCheck(next, !red)) continue;
        const screen = suppliesScreen(next, king, move, red);
        const reply = legal(next, !red).next();
        if (reply.done) (screen ? screenMates : otherQuietMates).push(code(move));
        else if (screen) escapes[code(move)] = code(reply.value);
    }
    return {inCheck: false, screenMates, otherQuietMates, escapes, prohibited};
}

const cases = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(cases.map(inspect)));
