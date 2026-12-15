import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { parseRecordText } from '../../src/xiangqi/recordFormat.ts';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('./arena.mjs', import.meta.url));
const executable = process.platform === 'win32' ? 'chess-cpp.exe' : 'chess-cpp';
const engine = process.env.CHESS_CPP_EXE || fileURLToPath(
    new URL('../../modules/xiangqi-engine/build/release/' + executable, import.meta.url));
const standard = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';

async function fixture(t, board, turn, moves, playerName = 'a') {
    const dir = await mkdtemp(join(tmpdir(), 'xiangqi-arena-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const output = join(dir, 'games');
    const path = join(dir, 'plan.json');
    const plan = {
        version: 3, engine, output, maxPlies: 2, concurrency: 2,
        search: { depth: 2, timeMs: 1000, threads: 1 },
        players: { a: { name: playerName, weights: null }, b: { name: 'b', weights: null } },
        pairs: [{ id: 'pair', opening: { id: 'setup', group: 'test', phase: 'endgame', board, turn, moves } }],
    };
    await writeFile(path, JSON.stringify(plan));
    return {
        dir, output, plan, path,
        save: () => writeFile(path, JSON.stringify(plan)),
        run: (nodeArgs=[]) => exec(process.execPath, [...nodeArgs, cli, '--plan', path], { windowsHide: true }),
        read: async name => JSON.parse(await readFile(join(output, name), 'utf8')),
    };
}

// Only the test arena child sees this replacement. The C++ legality check and
// local search still use the actual release binary.
const cloudPreload = ['--import', 'data:text/javascript,' + encodeURIComponent(`
    import { ChildProcess } from 'node:child_process';
    const spawn = ChildProcess.prototype.spawn;
    ChildProcess.prototype.spawn = function(options) {
        if (options.args[1] === 'search') console.log('fixture search budget ' + options.args[5]);
        return spawn.call(this, options);
    };
    globalThis.fetch = async url => {
        const p = url.searchParams;
        console.log('fixture lookup ' + url.protocol + ' ' + (p.get('ban') || '-'));
        if (p.has('ban')) await new Promise(resolve => setTimeout(resolve, 40));
        const red = p.get('board').endsWith(' w');
        return new Response(p.has('endgame') ? 'egtb:a1a2' : red ? 'move:c3c4' : 'move:c6c5');
    };
`)];

test('cloud book hits follow the opted-in player across seats, replay locally and annotate PGN', async t => {
    const f = await fixture(t, standard, 'red', []);
    f.plan.resume = true;
    f.plan.players.a.chessdb = 'https';
    f.plan.pairs.push({id:'end', opening:{...f.plan.pairs[0].opening, id:'end',
        board:'00000c000/000000008/000000000/000000000/000000000/000000000/700000000/000000000/100000000/000050000'}});
    await f.save();
    const first = await f.run(cloudPreload);
    assert.match(first.stdout, /fixture lookup https:/);
    const {games} = await f.read('summary.json');
    const samples = [];
    for (const game of games) {
        const record = await f.read(game.file);
        const pgn = parseRecordText(await readFile(join(f.output, game.file.replace(/\.json$/, '.pgn')), 'utf8'));
        assert.deepEqual(pgn.moves, record.moves);
        for (const step of record.learning.timeline) {
            if (step.source === 'forced') assert.equal(step.score, undefined);
            else if (step.source) {
                assert.equal(step.turn, game.red === 'a' ? 'red' : 'black');
                assert.ok(['chessdb-opening', 'chessdb-endgame'].includes(step.source));
                assert.equal(step.source, game.pairId === 'end' ? 'chessdb-endgame' : 'chessdb-opening');
                assert.ok(Number.isSafeInteger(step.bookMs));
                assert.ok(['score','depth','nodes','threads','ms'].every(key => !(key in step)));
                assert.match(pgn.annotations[step.ply], step.source === 'chessdb-opening' ? /云库开局/ : /云库残局/);
                assert.doesNotMatch(pgn.annotations[step.ply], /评分|深度|节点/);
                samples.push([game.pairId, step.turn]);
            } else assert.ok(Number.isInteger(step.score) && step.depth > 0);
        }
    }
    assert.deepEqual(samples, [['pair','red'], ['pair','black'], ['end','red']]);
    assert.doesNotMatch((await f.run(cloudPreload)).stdout, /fixture lookup|fixture search budget/);
    const file = games[0].file;
    const record = await f.read(file);
    const step = record.learning.timeline[0];
    // Resume this hit from the partial checkpoint without asking ChessDB again.
    await writeFile(join(f.output, '.checkpoints', file), JSON.stringify({pairId:games[0].pairId, red:games[0].red,
        openingId:games[0].openingId, timeline:[step]}));
    await rm(join(f.output, file));
    assert.doesNotMatch((await f.run(cloudPreload)).stdout, /fixture lookup/);
    assert.deepEqual((await f.read(file)).learning.timeline[0], step);
    step.source = 'chessdb-endgame';
    await writeFile(join(f.output, file), JSON.stringify(record));
    await assert.rejects(f.run(cloudPreload), e => e.stderr.includes('saved cloud phase mismatch'));
    step.source = 'chessdb-opening';
    step.score = 0;
    await writeFile(join(f.output, file), JSON.stringify(record));
    await assert.rejects(f.run(cloudPreload), e => e.stderr.includes('cloud move cannot have search statistics'));
});

test('a cloud miss respects diversity bans and spends only the remaining search budget', async t => {
    const f = await fixture(t, standard, 'red', []);
    Object.assign(f.plan, {singleGamePerStart:true, maxPlies:1, diversityPlies:1, diversityChoices:1});
    f.plan.players.a.chessdb = 'http';
    await f.save();
    const {stdout} = await f.run(cloudPreload);
    assert.match(stdout, /fixture lookup http: .*move:c3c4/);
    const budget = Number(/fixture search budget (\d+)/.exec(stdout)?.[1]);
    assert.ok(budget > 0 && budget <= f.plan.search.timeMs-30, stdout);
    const [step] = (await f.read('pair-00001-red-a.json')).learning.timeline;
    assert.notEqual(step.code, '2625');
    assert.equal(step.source, undefined);
    assert.ok(Number.isInteger(step.score));
    const legacy = await fixture(t, standard, 'red', []);
    Object.assign(legacy.plan, {version:1, singleGamePerStart:true, maxPlies:1});
    legacy.plan.players.a.chessdb = 'https';
    await legacy.save();
    assert.doesNotMatch((await legacy.run(cloudPreload)).stdout, /fixture lookup/);
});

test('black-first replay keeps the prefix, swaps seats and leaves capped games unfinished', async t => {
    const f = await fixture(t, standard, 'black', ['0304']);
    await f.run();
    const { games } = await f.read('summary.json');
    assert.deepEqual(games.map(g => g.red), ['a', 'b']);
    for (const g of games) {
        assert.equal(g.result, '*');
        assert.equal(g.reason, 'ply limit');
        const record = await f.read(g.file);
        assert.equal(g.replayFile, undefined);
        assert.equal(record.learning.replayFile, undefined);
        assert.equal(record.format, 'xiangqi-record');
        assert.equal(record.initialTurn, 'black');
        assert.equal(record.setup, standard);
        assert.deepEqual(record.moves[0], ['black', 0, 3, 0, 4]);
        const pgn = parseRecordText(await readFile(join(f.output, g.file.replace(/\.json$/, '.pgn')), 'utf8'));
        assert.deepEqual(pgn.moves, record.moves);
        assert.equal(pgn.initialTurn, record.initialTurn);
        assert.equal(pgn.result, g.result);
        assert.equal(record.moves.length, 3);
        assert.equal(record.learning.prefixPlies, 1);
        assert.deepEqual(record.learning.timeline.map(s => [s.ply, s.turn]), [[2, 'red'], [3, 'black']]);
        assert.equal(record.learning.timeline[0].board.split('/')[4], 'e00000000');
        for (const step of record.learning.timeline) {
            assert.deepEqual(record.moves[step.ply - 1], [step.turn, ...Array.from(step.code, Number)]);
            assert.ok(Number.isInteger(step.score) && step.depth > 0 && step.nodes > 0);
        }
    }
    await assert.rejects(f.run(), error => error.stderr.includes('EEXIST'));
});

test('a paired match can run each player with its own engine binary', async t => {
    const f = await fixture(t, standard, 'red', []);
    f.plan.engine = process.execPath;
    f.plan.players.a.engine = engine;
    f.plan.players.b.engine = engine;
    await f.save();
    await f.run();
    const { games } = await f.read('summary.json');
    assert.deepEqual(games.map(game => game.red), ['a', 'b']);
    for (const game of games) {
        const record = await f.read(game.file);
        assert.equal(record.learning.timeline.filter(move => move.depth > 0).length, 2);
    }
});

test('search switches follow the player across colors and override the shared setting', async t => {
    const f = await fixture(t, standard, 'red', []);
    f.plan.maxPlies = 1;
    Object.assign(f.plan.search, { depth: 5, timeMs: 30000, rootVerification: false, recordPv: true, adaptiveVerification: false,
        threatOrdering: false, cycleSearch: true, tacticalVerification: false,
        forwardPruning: true, singularExtension: false, rootHeuristics: false });
    f.plan.players.b.search = { forwardPruning: false, adaptiveVerification: true,
        threatOrdering: true, cycleSearch: false, tacticalVerification: true };
    await f.save();
    await f.run();
    const { games } = await f.read('summary.json');
    const counts = [];
    for (const game of games) {
        const { stdout } = await exec(engine, ['search', standard, 'red', '5', '30000', '1',
            '--root-verification', '0', '--adaptive-verification', game.red === 'b' ? '1' : '0',
            '--threat-ordering', game.red === 'b' ? '1' : '0', '--cycle-search', game.red === 'a' ? '1' : '0',
            '--tactical-verification', game.red === 'b' ? '1' : '0',
            '--forward-pruning', game.red === 'a' ? '1' : '0',
            '--singular-extension', '0', '--root-heuristics', '0',
            '--reversible', standard + ',red,-'], { windowsHide: true });
        const [, code, score, depth, nodes] = /bestmove (\d+) score (-?\d+) depth (\d+) nodes (\d+)/.exec(stdout);
        const step = (await f.read(game.file)).learning.timeline[0];
        assert.deepEqual([step.code, step.score, step.depth, step.nodes], [code, +score, +depth, +nodes]);
        counts.push(step.nodes);
    }
    assert.notEqual(counts[0], counts[1]);
});

test('diversified scored self-play writes every move score into PGN annotations', async t => {
    const f = await fixture(t, standard, 'red', []);
    Object.assign(f.plan, { singleGamePerStart: true, scoreForcedMoves: true,
        diversityPlies: 2, diversityChoices: 1 });
    f.plan.search = { depth: 2, timeMs: 120, threads: 1 };
    for (let i = 2; i <= 8; i++) f.plan.pairs.push({ id: `pair${i}`,
        opening: { ...f.plan.pairs[0].opening, id: `setup-${i}` } });
    await f.save();
    await f.run();
    const { games } = await f.read('summary.json');
    assert.equal(games.length, 8);
    const firstMoves = [];
    for (const game of games) {
        const record = await f.read(game.file);
        firstMoves.push(record.moves[0].slice(1).join(''));
        const pgn = parseRecordText(await readFile(join(f.output, game.file.replace(/\.json$/, '.pgn')), 'utf8'));
        assert.equal(Object.keys(pgn.annotations).length, record.moves.length);
        for (const step of record.learning.timeline) {
            assert.ok(pgn.annotations[step.ply].includes('\u8bc4\u5206'));
            assert.ok(pgn.annotations[step.ply].includes(String(step.score)));
            assert.ok(pgn.annotations[step.ply].includes(String(step.depth)));
        }
    }
    assert.ok(new Set(firstMoves).size > 1, firstMoves);
});

test('oversized training metadata has a lightweight importable replay', async t => {
    const f = await fixture(t, standard, 'black', ['0304'], 'A'.repeat(512000));
    await f.run();
    const { games } = await f.read('summary.json');
    for (const g of games) {
        const record = await f.read(g.file);
        assert.ok(JSON.stringify(record).length > 512000);
        assert.equal(record.learning.replayFile, g.replayFile);
        assert.equal(record.learning.timeline.length, 2);
        const replay = await f.read(g.replayFile);
        const { learning, ...expectedReplay } = record;
        assert.deepEqual(replay, expectedReplay);
        assert.ok(JSON.stringify(replay).length <= 512000);
    }
});

test('a forced stalemate is scored as a win for red from either seat', async t => {
    const board = '0000c0000/100000000/010000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000';
    const f = await fixture(t, board, 'red', []);
    await f.run();
    const { games } = await f.read('summary.json');
    assert.deepEqual(games.map(g => [g.red, g.result, g.reason]),
        [['a', '1-0', 'stalemate'], ['b', '1-0', 'stalemate']]);
});

test('only reply in game 4 bypasses search in v3 and remains a searched ply in frozen v2', async t => {
    // In the original one-minute batch Black spent 60,001 ms on 4041 at ply 106.
    const board = '000bc0001/000000000/00d800000/000000000/000002000/000000000/0000000e0/200030000/000040000/003450000';
    const current = await fixture(t, board, 'black', []);
    // Node is an executable but cannot answer a chess search. A successful game
    // proves we bypassed the call rather than discarding an engine reply.
    Object.assign(current.plan, { resume: true, singleGamePerStart: true, maxPlies: 1, engine: process.execPath });
    await current.save();
    await current.run();
    const name = 'pair-00001-red-a.json';
    const record = await current.read(name);
    assert.deepEqual(record.moves, [['black', 4, 0, 4, 1]]);
    assert.deepEqual(record.learning.timeline, [{ ply: 1, board, turn: 'black', source: 'forced', code: '4041' }]);
    await current.run();
    record.learning.timeline[0].score = 0;
    await writeFile(join(current.output, name), JSON.stringify(record));
    await assert.rejects(current.run(), e => e.stderr.includes('forced move cannot have search statistics'));

    const legacy = await fixture(t, board, 'black', []);
    Object.assign(legacy.plan, { version: 2, singleGamePerStart: true, maxPlies: 1 });
    await legacy.save();
    await legacy.run();
    const [searched] = (await legacy.read(name)).learning.timeline;
    assert.equal(searched.code, '4041');
    assert.equal(searched.source, undefined);
    assert.ok(Number.isSafeInteger(searched.score) && searched.depth > 0 && searched.nodes > 0);
});

test('a terminal draw with one legal king move ends before a forced move is issued', async t => {
    const board = '0000c0000/' + '000000000/'.repeat(8) + '000500000';
    const f = await fixture(t, board, 'red', []);
    await assert.rejects(f.run(), e => e.stderr.includes('opening starts play in a terminal position'));
});

test('a prefix ending in threefold repetition cannot award a free game', async t => {
    const cycle = ['1927', '1022', '2719', '2210'];
    const f = await fixture(t, standard, 'red', [...cycle, ...cycle]);
    await assert.rejects(f.run(), error => error.stderr.includes('terminal position'));
    await assert.rejects(f.read('summary.json'), { code: 'ENOENT' });
});

test('historical sampling stops when current game rules end an older record early', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'xiangqi-history-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'cycling.json');
    const cycle = ['1927', '1022', '2719', '2210'];
    const moves = Array.from({ length: 20 }, (_, i) =>
        [i % 2 ? 'black' : 'red', ...Array.from(cycle[i % cycle.length], Number)]);
    await writeFile(path, JSON.stringify({ moves, turn: 'red', initialTurn: 'red', setup: standard }));
    const { stdout } = await exec(process.execPath, [cli, '--historical-starts', standard, path], { windowsHide: true });
    const starts = JSON.parse(stdout);
    assert.deepEqual(starts.map(s => s.id), ['cycling-6']);
    assert.deepEqual(starts[0].moves, [...cycle, ...cycle.slice(0, 2)]);
    const dense = await exec(process.execPath, [cli, '--historical-starts', standard, '--stride', '1', path]);
    assert.deepEqual(JSON.parse(dense.stdout).map(s => s.id), ['cycling-6', 'cycling-7']);
});

test('a defender completing the third occurrence leaves the checker to vary under the new rules', async t => {
    // Last two cycles from game 5. Frozen v1 batches must still reproduce their original draw.
    const board = '000010a00/0000b0100/00000c090/000000000/00a00000e/706000000/0000e00d7/000030000/000040000/083504000';
    const cycle = ['6162', '5251', '6261', '5152'];
    const f = await fixture(t, board, 'red', [...cycle, ...cycle]);
    await f.run();
    const result = await f.read('pair-00001-red-a.json');
    assert.notEqual(result.learning.timeline[0].code, cycle[0]);
    const legacy = await fixture(t, board, 'red', [...cycle, ...cycle]);
    legacy.plan.version = 1;
    await legacy.save();
    await assert.rejects(legacy.run(), e => e.stderr.includes('terminal position'));
});

test('resume accepts zero workers only for graph results on a small board', async t => {
    const board = '000000000/000c00000/000000000/000000000/000000000/000000000/000000000/000000000/000050000/000060000';
    const f = await fixture(t, board, 'black', []);
    Object.assign(f.plan, { resume: true, singleGamePerStart: true, maxPlies: 1 });
    await f.save();
    await f.run();
    const file = 'pair-00001-red-a.json';
    const record = await f.read(file);
    const step = record.learning.timeline[0];
    assert.equal(step.depth, 0);
    assert.equal(step.threads, 0);
    assert.ok(step.nodes > 0);
    await f.run();
    for (const invalid of [{ depth: 1 }, { nodes: 0 }, { score: 15 }]) {
        record.learning.timeline[0] = { ...step, ...invalid };
        await writeFile(join(f.output, file), JSON.stringify(record));
        await assert.rejects(f.run(), e => e.stderr.includes('invalid saved threads'));
    }
});

test('resumable batch continues a paused game from its last published ply', async t => {
    const f = await fixture(t, standard, 'red', []);
    const pauseFile = join(f.dir, 'pause');
    Object.assign(f.plan, { resume: true, singleGamePerStart: true, pauseFile, concurrency: 1, maxPlies: 4 });
    f.plan.search = { depth: 32, timeMs: 120, threads: 2 };
    f.plan.pairs.push({ id: 'pair2', opening: { ...f.plan.pairs[0].opening, id: 'second', moves: ['1927'] } });
    await f.save();
    const pending = f.run();
    const file = 'pair-00001-red-a.json';
    const checkpoint = join('.checkpoints', file);
    try {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            const state = await f.read(checkpoint).catch(e => { if (e.code !== 'ENOENT') throw e; });
            if (state?.timeline.length) {
                await writeFile(pauseFile, '');
                break;
            }
            await wait(10);
        }
    } finally {
        await pending;
    }
    const interrupted = await f.read(checkpoint);
    assert.ok(interrupted.timeline.length >= 1 && interrupted.timeline.length < f.plan.maxPlies);
    const partial = await f.read('summary.json');
    assert.equal(partial.complete, false);
    assert.equal(partial.totalGames, 2);
    assert.deepEqual(partial.games, []);
    await rm(pauseFile);
    await f.run();
    const result = await f.read('summary.json');
    assert.equal(result.complete, true);
    assert.deepEqual(result.games.map(g => g.file), [file, 'pair-00002-red-b.json']);
    const record = await f.read(file);
    assert.deepEqual(record.learning.timeline.slice(0, interrupted.timeline.length), interrupted.timeline);
    await assert.rejects(f.read(checkpoint), { code: 'ENOENT' });

    // Completed records are validated and reused without rewriting or searching.
    const recordPath = join(f.output, file);
    const keptPgn = recordPath.replace(/\.json$/, '.pgn');
    const missingPgn = join(f.output, result.games[1].file.replace(/\.json$/, '.pgn'));
    const annotated = (await readFile(keptPgn, 'utf8')).replace('\n\n', '\n\n{复盘注解}\n');
    await writeFile(keptPgn, annotated);
    await rm(missingPgn);
    await utimes(recordPath, new Date(0), new Date('2001-01-01'));
    await f.run();
    assert.equal((await stat(recordPath)).mtime.toISOString(), '2001-01-01T00:00:00.000Z');
    assert.equal(await readFile(keptPgn, 'utf8'), annotated);
    assert.deepEqual(parseRecordText(await readFile(missingPgn, 'utf8')).moves, (await f.read(result.games[1].file)).moves);
    f.plan.search.timeMs++;
    await f.save();
    await assert.rejects(f.run(), e => e.stderr.includes('plan or engine changed'));
    f.plan.search.timeMs--;
    await f.save();
    record.learning.timeline[0].board = '';
    await writeFile(recordPath, JSON.stringify(record));
    await assert.rejects(f.run(), e => e.stderr.includes('saved board mismatch'));
});

test('a supervisor disconnect aborts ongoing engine searches and preserves the checkpoint', async t => {
    const f = await fixture(t, standard, 'red', []);
    Object.assign(f.plan, { resume: true, singleGamePerStart: true, maxPlies: 4 });
    f.plan.search = { depth: 64, timeMs: 60000, threads: 2 };
    await f.save();
    const proc = exec(process.execPath, [cli, '--plan', f.path, '--supervised'], { timeout: 10000, windowsHide: true });
    const done = assert.rejects(proc, e => e.code === 1 && e.stderr.includes('batch supervisor disconnected'));
    const checkpoint = join('.checkpoints', 'pair-00001-red-a.json');
    try {
        const deadline = Date.now() + 5000;
        let state;
        do {
            state = await f.read(checkpoint).catch(e => { if (e.code !== 'ENOENT') throw e; });
            if (state) break;
            await wait(10);
        } while (Date.now() < deadline);
        assert.ok(state);
    } finally {
        proc.child.stdin.end();
        await done;
    }
    assert.equal((await f.read('summary.json')).complete, false);
    assert.equal((await f.read(checkpoint)).pairId, 'pair');
});

test('principal variations follow the searched seat and survive replay validation', async t => {
    const f = await fixture(t, standard, 'red', []);
    f.plan.resume = true;
    f.plan.maxPlies = 4;
    f.plan.search = { depth: 5, timeMs: 3000, threads: 2, recordPv: true };
    f.plan.players.b.search = { recordPv: false };
    await f.save();
    await f.run();
    await f.run();
    for (const game of (await f.read('summary.json')).games) {
        const record = await f.read(game.file);
        const { timeline } = record.learning;
        for (const step of timeline) {
            if (step.turn === (game.red === 'a' ? 'red' : 'black')) {
                assert.equal(step.pv[0], step.code);
                assert.ok(step.pv.length <= step.depth);
            } else assert.equal(step.pv, undefined);
        }
        if (game.red === 'a') {
            assert.ok(timeline[0].pv.length >= 3);
            timeline[0].pv[0] = '0000';
            await writeFile(join(f.output, game.file), JSON.stringify(record));
        }
    }
    await assert.rejects(f.run(), e => e.stderr.includes('invalid principal variation'));
});

test('persistent games reuse one engine per seat and never share a plan across games', async t => {
    const f = await fixture(t, standard, 'red', []);
    f.plan.resume = true;
    f.plan.maxPlies = 6;
    f.plan.search = { depth: 5, timeMs: 1000, threads: 2, rootHeuristics: true, persistent: true, recordPv: true };
    await f.save();
    const preload = ['--import', 'data:text/javascript,' + encodeURIComponent(`
        import { ChildProcess } from 'node:child_process';
        const spawn = ChildProcess.prototype.spawn;
        ChildProcess.prototype.spawn = function(options) {
            if (options.args[1] === 'serve') console.log('arena session');
            return spawn.call(this, options);
        };
    `)];
    const result = await f.run(preload);
    assert.equal(result.stdout.match(/arena session/g)?.length, 4);
    for (const game of (await f.read('summary.json')).games) {
        const { timeline } = (await f.read(game.file)).learning;
        for (const [i, step] of timeline.entries()) {
            assert.equal(step.strategy.linked, i >= 2);
            const pv = timeline[i - 2]?.pv;
            const expected = pv?.length >= 3 && pv[1] === timeline[i - 1].code ? pv[2] : 'none';
            assert.equal(step.strategy.previousPv, expected);
        }
    }
    assert.doesNotMatch((await f.run(preload)).stdout, /arena session/);
});
