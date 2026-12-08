import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { analyzePosition } from '../skills/xiangqi-engine/scripts/search.mjs';

const name = process.platform === 'win32' ? 'chess-cpp.exe' : 'chess-cpp';
const engine = process.env.CHESS_CPP_EXE || fileURLToPath(new URL('../modules/xiangqi-engine/build/release/' + name, import.meta.url));
const native = { skip: !existsSync(engine) && 'Build chess-cpp to run native search checks' };
const [fixture] = JSON.parse(readFileSync(new URL('./positions-v1.json', import.meta.url), 'utf8'));
const board = fixture.board.split('/').map(rank => [...rank].map(piece => parseInt(piece, 16)));
const position = {
    board, turn: 'black', terminal: null, bans: [], quietPlies: 0,
    legal: fixture.legal.split(' ').map(code => ({ code })),
    reversible: { origin: fixture.board, first: 'black', moves: [] },
};

test('searches separate candidates and preserves the sign for a restricted Black move', native, async () => {
    const options = { engine, depth: 2, timeMs: 2000 };
    const { candidates } = await analyzePosition(position, { ...options, top: 3 });
    assert.equal(new Set(candidates.map(m => m.code)).size, 3);
    for (const move of candidates) {
        assert.equal(move.depth, 2);
        assert.ok(move.nodes > 0 && move.allocatedMs <= options.timeMs);
        assert.equal(move.scoreRed, -move.scoreTurn);
    }
    const [forced] = (await analyzePosition(position, { ...options, only: candidates[0].code })).candidates;
    assert.equal(forced.code, candidates[0].code);
    assert.equal(forced.scoreTurn, candidates[0].scoreTurn);
});

test('search carries a FEN clock across a known move to the 60-ply draw', native, async () => {
    const encoded = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';
    const origin = encoded.split('/').map(rank => [...rank].map(piece => parseInt(piece, 16)));
    origin[5][0] = origin[6][0];
    origin[6][0] = 0;
    const after = origin.map(rank => rank.map(piece => piece.toString(16)).join('')).join('/');
    const legal = execFileSync(engine, ['legal', after, 'black'], { encoding: 'utf8', windowsHide: true }).trim().split(/\s+/);
    // Only one ply of history is known. Starting Red's clock at 58 makes
    // Black's pawn move the 60th quiet ply and therefore an immediate draw.
    const afterPawn = {
        ...position, board: origin, quietPlies: 59, reversible: { origin: encoded, first: 'red', moves: ['0605'] },
        legal: legal.map(code => ({ code })),
    };
    const [move] = (await analyzePosition(afterPawn, { engine, depth: 2, timeMs: 1000, only: '0304' })).candidates;
    assert.equal(move.code, '0304');
    assert.equal(move.scoreTurn, 0);
    assert.ok(move.depth > 0);
});

test('a terminal position needs no native process and a nonexistent candidate is rejected', async () => {
    const terminal = { result: '1/2-1/2', reason: 'no attacking material' };
    const outcome = await analyzePosition({ ...position, terminal }, { engine: 'unused-executable' });
    assert.deepEqual(outcome.candidates, []);
    assert.deepEqual(outcome.terminal, terminal);
    await assert.rejects(analyzePosition(position, { only: '0000' }), /合法着法/);
});

test('a solved four-piece ending reports its exact score and distance at depth zero', native, async () => {
    const encoded = '000000000/0000c0000/00000b000/000000000/000000000/000000000/000000000/000000020/000000000/000500000';
    const legal = execFileSync(engine, ['legal', encoded, 'black'], { encoding: 'utf8', windowsHide: true });
    const ending = {
        ...position, board: encoded.split('/').map(rank => [...rank].map(p => parseInt(p, 16))),
        legal: legal.trim().split(/\s+/).map(code => ({ code })),
        reversible: { origin: encoded, first: 'black', moves: [] },
    };
    const [move] = (await analyzePosition(ending, { engine, timeMs: 5000 })).candidates;
    assert.equal(move.depth, 0);
    assert.equal(move.graph.distance, 34);
    assert.ok(move.scoreRed > 990000 && move.scoreTurn === -move.scoreRed);
});
