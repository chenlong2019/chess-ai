import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { canMove, isCheck } from '../../src/xiangqi/engine/ChessPieceRule.js';
import { drawReason, reversibleHistory } from '../../src/xiangqi/engine/draw.js';
import { ruleHistoryArgs } from '../cpp-rule-history.mjs';
import { qualityFlags } from '../cpp-search-quality.mjs';
import { checkBookMove, cloudBookPhase, createBookLookup } from '../chessdb-book.mjs';
import { moveKey } from '../../src/xiangqi/engine/repetition.js';
import { advance, input } from '../strength-replay.mjs';
import { exportPgn } from '../../src/xiangqi/recordFormat.ts';

const run = promisify(execFile);
const movePattern = /^[0-8][0-9][0-8][0-9]$/;
const searchModeFlags = {
    rootVerification: '--root-verification',
    adaptiveVerification: '--adaptive-verification',
    ...qualityFlags,
    forwardPruning: '--forward-pruning',
    singularExtension: '--singular-extension',
    rootHeuristics: '--root-heuristics',
};
const sideToMove = game => game.red ? 'red' : 'black';
const encodeBoard = game => game.board.map(rank => rank.map(n => n.toString(16)).join('')).join('/');
const seat = (turn, red) => turn === 'red' ? red : red === 'a' ? 'b' : 'a';
const cloudSource = source => source === 'chessdb-opening' || source === 'chessdb-endgame';

function initialGame(opening, rulesVersion = 2) {
    const { board: encoded, turn } = opening;
    assert.match(encoded, /^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/, 'invalid starting board');
    assert.ok(turn === 'red' || turn === 'black', 'invalid starting side');
    const board = encoded.split('/').map(rank => [...rank].map(n => parseInt(n, 16)));
    const pieces = [];
    const counts = Array(15).fill(0);
    const pawnFiles = new Set();
    const kings = [];
    // Keep custom setups importable by the mobile record reader.
    for (const [row, rank] of board.entries()) {
        for (const [col, p] of rank.entries()) {
            if (!p) continue;
            const kind = (p - 1) % 7 + 1;
            const homeRank = p < 8 ? 9 - row : row;
            const color = p < 8 ? 'red' : 'black';
            assert.ok(++counts[p] <= (kind === 7 ? 5 : kind === 5 ? 1 : 2), 'too many pieces of one kind');
            if (kind === 5) {
                assert.ok(col >= 3 && col <= 5 && homeRank <= 2, 'king outside palace');
                kings.push({ row, col });
            }
            if (kind === 4) {
                assert.ok((homeRank === 1 && col === 4) ||
                    ([0, 2].includes(homeRank) && [3, 5].includes(col)), 'invalid advisor square');
            }
            if (kind === 3) {
                assert.ok(([0, 4].includes(homeRank) && [2, 6].includes(col)) ||
                    (homeRank === 2 && [0, 4, 8].includes(col)), 'invalid elephant square');
            }
            if (kind === 7 && homeRank < 5) {
                const file = color + col;
                assert.ok(homeRank >= 3 && col % 2 === 0 && !pawnFiles.has(file), 'invalid home pawn');
                pawnFiles.add(file);
            }
            pieces.push({ id: row * 9 + col, at: { row, col }, color });
        }
    }
    assert.ok(counts[5] === 1 && counts[12] === 1, 'missing king');
    const [top, bottom] = kings;
    assert.ok(top.col !== bottom.col || board.slice(top.row + 1, bottom.row).some(rank => rank[top.col]), 'facing kings');
    assert.ok(!isCheck(board.slice().reverse(), turn === 'black'), 'side that just moved is in check');
    return { board, red: turn === 'red', pieces, history: [], rulesVersion };
}

// Older match records may carry on past today's draw rules.
async function historicalStarts(path, standard, stride) {
    const record = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
    const group = basename(path, extname(path));
    const board = record.setup ?? standard;
    const turn = record.initialTurn ?? record.moves[0]?.[0] ?? 'red';
    const game = initialGame({ board, turn });
    const moves = [], starts = [];
    for (const [ply, move] of record.moves.entries()) {
        const bans = new Set(input(game).banned);
        if (status(game, bans)) break;
        if (ply >= 6 && ply < record.moves.length - 3 && (ply - 6) % stride === 0) {
            const majors = game.board.flat().filter(p => [1, 2, 6, 8, 9, 13].includes(p)).length;
            const phase = majors < 6 ? 'endgame' : ply <= 14 ? 'opening' : 'middlegame';
            starts.push({ id: group + '-' + ply, group, board, turn, moves: [...moves], phase });
        }
        assert.equal(move[0], sideToMove(game), 'invalid side in ' + group + ' ply ' + (ply + 1));
        const code = move.slice(1).join('');
        if (bans.has(moveKey(...Array.from(code, Number)))) break;
        checkedMove(game, code, bans);
        moves.push(code);
    }
    return starts;
}

function playableMoves(game, bans, limit = 1) {
    const rules = game.board.slice().reverse();
    const moves = [];
    for (const piece of game.pieces) {
        if (piece.color !== sideToMove(game)) continue;
        const { row: y, col: x } = piece.at;
        for (let ty = 0; ty < 10; ty++) for (let tx = 0; tx < 9; tx++) {
            if (bans.has(moveKey(x, y, tx, ty)) || !canMove(rules, 9-y, x, 9-ty, tx)) continue;
            moves.push(`${x}${y}${tx}${ty}`);
            if (moves.length === limit) return moves;
        }
    }
    return moves;
}

function status(game, bans, playable = playableMoves(game, bans)) {
    if (!playable.length) {
        let reason = isCheck(game.board.slice().reverse(), game.red) ? 'checkmate' : 'stalemate';
        if (bans.size && playableMoves(game, new Set()).length) reason = 'all moves prohibited by repetition';
        return { result: game.red ? '0-1' : '1-0', reason };
    }
    const reason = drawReason(game.board, sideToMove(game), game.history, game.rulesVersion >= 2);
    return reason ? { result: '1/2-1/2', reason } : null;
}

function checkedMove(game, code, bans) {
    assert.match(code, movePattern, 'invalid move coordinates');
    assert.ok(!bans.has(moveKey(...Array.from(code, Number))), 'move violates repetition rule: ' + code);
    advance(game, code);
}

function prepareOpening(opening, rulesVersion) {
    const game = initialGame(opening, rulesVersion);
    for (const code of opening.moves) {
        const bans = new Set(input(game).banned);
        assert.ok(!status(game, bans), 'opening continues beyond the end of the game');
        checkedMove(game, code, bans);
    }
    assert.ok(!status(game, new Set(input(game).banned)), 'opening starts play in a terminal position: ' + opening.id);
    return game;
}

function moveRecord(turn, code) {
    return [turn, ...Array.from(code, Number)];
}

// A short TT prefix is useful evidence only when it belongs to this decision.
// Never feed the prediction back to the players or fill gaps with later moves.
function checkPv(step, game) {
    assert.ok(Array.isArray(step.pv) && step.pv[0] === step.code &&
        step.pv.length <= Math.max(1, step.depth) && step.pv.every(m => typeof m === 'string' && movePattern.test(m)),
        'invalid principal variation');
    const branch = { ...game, history: [...game.history] };
    for (const code of step.pv) {
        assert.ok(!drawReason(branch.board, sideToMove(branch), branch.history, branch.rulesVersion >= 2),
            'principal variation continued after a draw');
        checkedMove(branch, code, new Set(input(branch).banned));
    }
}

// A session belongs to one seat of one game, including when both seats use
// the same binary. A resumed checkpoint starts with fresh search caches.
function startSession(engine, signal) {
    const child = spawn(engine, ['serve'], { signal, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const lines = reader[Symbol.asyncIterator]();
    let failure, id = 0;
    const close = () => {
        reader.close();
        child.kill();
    };
    const fail = error => { failure ??= error; close(); };
    child.on('error', fail);
    child.stdin.on('error', fail);
    return {
        close,
        async request(args, timeout) {
            signal.throwIfAborted();
            if (failure) throw failure;
            assert.ok(args.every(word => !/[\t\r\n]/.test(word)), 'invalid serve argument');
            const timer = setTimeout(() => fail(new Error('arena search timed out')), timeout);
            try {
                child.stdin.write([++id, ...args].join('\t') + '\n');
                const line = await lines.next();
                signal.throwIfAborted();
                if (failure) throw failure;
                assert.ok(!line.done, 'arena engine exited during search');
                if (line.value.startsWith('error\t')) throw new Error(line.value);
                return line.value;
            } finally {
                clearTimeout(timer);
            }
        },
    };
}

async function search(engine, player, board, turn, limits, state, signal, reversible, extraBans, sessions) {
    const args = ['search', board, turn, String(limits.depth), String(limits.timeMs), String(limits.threads)];
    for (const [name, flag] of Object.entries(searchModeFlags)) {
        if (limits[name] !== undefined) args.push(flag, limits[name] ? '1' : '0');
    }
    if (reversible) args.push(...ruleHistoryArgs(reversible));
    if (player.weights) args.push('--weights', player.weights);
    if (player.nnue) args.push('--nnue', player.nnue);
    for (const hash of state.history.slice(-128)) args.push('--history', hash.toString(16));
    for (const key of [...state.banned, ...extraBans]) {
        const from = Math.floor(key / 90), to = key % 90;
        args.push('--ban', [from % 9, Math.floor(from / 9), to % 9, Math.floor(to / 9)].join(''));
    }
    if (limits.recordPv) args.push('--diagnostics', 'lite');
    const timeout = limits.timeMs + 15000;
    if (limits.persistent && !sessions.has(turn)) sessions.set(turn, startSession(engine, signal));
    const stdout = limits.persistent ? await sessions.get(turn).request(args, timeout) :
        (await run(engine, args, { signal, windowsHide: true, timeout })).stdout;
    if (limits.recordPv) {
        const { schemaVersion, position, result, strategy, config } = JSON.parse(stdout);
        if (limits.persistent) assert.equal(config.ttLifecycle, 'shared-process');
        for (const name of Object.keys(searchModeFlags)) {
            if (limits[name] !== undefined) assert.equal(config[name], limits[name], 'unexpected ' + name);
        }
        assert.ok(schemaVersion === 1 && position.board === board && position.sideToMove === turn,
            'unexpected search diagnostics');
        return { code: result.bestMove, score: result.score, depth: result.completedDepth,
            nodes: result.nodes, ms: Math.floor(result.elapsedUs / 1000), threads: result.workers, pv: result.pv,
            ...(limits.persistent && strategy ? { strategy } : {}) };
    }
    const match = /^bestmove ([0-8][0-9][0-8][0-9]) score (-?\d+) depth (\d+) nodes (\d+) ms (\d+) threads (\d+)$/.exec(stdout.trim());
    assert.ok(match, 'no valid search result for playable position: ' + stdout.trim());
    return { code: match[1], score: Number(match[2]), depth: Number(match[3]),
        nodes: Number(match[4]), ms: Number(match[5]), threads: Number(match[6]) };
}

// Within a batch each target has one writer. Readers may open the previous
// snapshot while the next one is written, including during offline training.
async function publish(path, text) {
    const tmp = path + '.tmp';
    await writeFile(tmp, text);
    // A Windows reader can briefly lock the old snapshot. Retry the atomic
    // replacement only, leaving the previous checkpoint intact on failure.
    for (let attempt = 0; ; attempt++) {
        try {
            return await rename(tmp, path);
        } catch (error) {
            if (process.platform !== 'win32' || attempt >= 3 || !['EPERM', 'EBUSY'].includes(error.code)) throw error;
            await delay(10 * 2 ** attempt);
        }
    }
}

async function optionalJson(path) {
    try {
        return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
    }
}

async function paused(plan) {
    if (!plan.pauseFile) return false;
    try {
        await access(plan.pauseFile);
        return true;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return false;
    }
}

function diversityBans(plan, task, ply, playable) {
    const library = [...new Set(playable)].sort();
    if (!plan.diversityPlies || ply >= plan.diversityPlies || library.length <= 1) return [];
    const count = Math.min(library.length, plan.diversityChoices ?? 1);
    const digest = createHash('sha256').update(`${task.pairId}:${ply}`).digest();
    const start = digest.readUInt32BE(0) % library.length;
    const allowed = new Set(Array.from({length:count}, (_, i) => library[(start+i) % library.length]));
    return library.filter(code => !allowed.has(code))
        .map(code => moveKey(...Array.from(code, Number)));
}

async function restoreLine(plan, task, timeline, signal) {
    const {opening, red} = task;
    const game = prepareOpening(opening, plan.version);
    const moves = opening.moves.map((code, i) => moveRecord(game.history[i].turn, code));
    assert.ok(Array.isArray(timeline) && timeline.length <= plan.maxPlies, 'invalid saved timeline');
    for (const [i, step] of timeline.entries()) {
        const bans = new Set(input(game).banned);
        const playable = playableMoves(game, bans, plan.diversityPlies && i < plan.diversityPlies ? 100 :
            plan.version >= 3 || plan.scoreForcedMoves ? 2 : 1);
        assert.ok(!status(game, bans, playable), 'saved line continued after adjudication');
        assert.equal(step.board, encodeBoard(game), 'saved board mismatch');
        assert.equal(step.turn, sideToMove(game), 'saved side mismatch');
        assert.equal(step.ply, moves.length + 1, 'saved ply mismatch');
        for (const key of diversityBans(plan, task, i, playable)) bans.add(key);
        const player = plan.players[seat(step.turn, red)];
        if (!step.source && (player.search?.recordPv ?? plan.search.recordPv)) checkPv(step, game);
        else assert.ok(!('pv' in step), 'unexpected saved principal variation');
        if (!cloudSource(step.source)) assert.ok(!('bookMs' in step), 'unexpected saved cloud lookup time');
        if (plan.version >= 3 && playable.length === 1 && !plan.scoreForcedMoves) {
            assert.equal(step.source, 'forced', 'missing forced move marker');
            assert.equal(step.code, playable[0], 'wrong forced move');
            assert.ok(['score', 'depth', 'threads', 'nodes', 'ms'].every(field => !(field in step)),
                'forced move cannot have search statistics');
        } else if (cloudSource(step.source)) {
            assert.ok(plan.version >= 2 && player.chessdb, 'cloud book not enabled for saved move');
            assert.ok(!plan.scoreForcedMoves || playable.length !== 1, 'forced move required search statistics');
            assert.equal(step.source, 'chessdb-' + cloudBookPhase({board:game.board, ply:moves.length}), 'saved cloud phase mismatch');
            assert.ok(['score', 'depth', 'threads', 'nodes', 'ms'].every(field => !(field in step)), 'cloud move cannot have search statistics');
            integer('saved cloud lookup time', step.bookMs, 0, Number.MAX_SAFE_INTEGER);
            const reversible = reversibleHistory(game.board, step.turn, game.history);
            assert.ok(await checkBookMove(player.engine ?? plan.engine, step.board, step.turn, step.code, reversible, signal),
                'saved cloud move failed local rule check');
        } else {
            assert.equal(step.source, undefined, 'invalid saved move source');
            assert.ok(Number.isSafeInteger(step.score), 'invalid saved score');
            integer('saved depth', step.depth, 0, player.search?.depth ?? plan.search.depth);
            // A root graph proof visits positions without starting alpha-beta workers.
            const graphProof = step.depth === 0 && game.pieces.length <= 4 && step.nodes > 0 &&
                (step.score === 0 || (Math.abs(step.score) >= 998904 && Math.abs(step.score) <= 998999));
            integer('saved threads', step.threads, graphProof ? 0 : 1, player.search?.threads ?? plan.search.threads);
            integer('saved nodes', step.nodes, 0, Number.MAX_SAFE_INTEGER);
            integer('saved elapsed time', step.ms, 0, Number.MAX_SAFE_INTEGER);
        }
        checkedMove(game, step.code, bans);
        moves.push(moveRecord(step.turn, step.code));
    }
    return { game, moves };
}

function gameResult(game, bans, ply, maxPlies, playable) {
    return status(game, bans, playable) ?? (ply === maxPlies ? { result: '*', reason: 'ply limit' } : null);
}

function summaryFor(task, outcome) {
    const { file, pairId, opening, red } = task;
    return { file, pairId, group: opening.group, openingId: opening.id, red, ...outcome };
}

function replayFor(opening, game, moves) {
    return { format: 'xiangqi-record', version: 1, setup: opening.board, initialTurn: opening.turn,
        moves, turn: sideToMove(game), cursor: 0 };
}

function scoreAnnotation(step) {
    if (cloudSource(step.source)) return (step.source === 'chessdb-opening' ? '云库开局' : '云库残局') + '，用时 ' + step.bookMs + ' ms';
    if (step.source === 'forced') return '\u552f\u4e00\u5408\u6cd5\u7740\u6cd5\uff0c\u672a\u6267\u884c\u641c\u7d22';
    const turnScore = step.score;
    const redScore = step.turn === 'red' ? turnScore : -turnScore;
    const unit = Math.abs(turnScore) >= 998000 ? '\u5c06\u6740\u8bc4\u5206' : '\u5206';
    return `\u8bc4\u5206 ${turnScore > 0 ? '+' : ''}${turnScore} ${unit}\uff08${step.turn === 'red' ? '\u7ea2\u65b9' : '\u9ed1\u65b9'}\u884c\u68cb\u89c6\u89d2\uff0c` +
        `\u7ea2\u65b9\u89c6\u89d2 ${redScore > 0 ? '+' : ''}${redScore}\uff09\uff0c\u6df1\u5ea6 ${step.depth}\uff0c\u8282\u70b9 ${step.nodes}\uff0c\u7528\u65f6 ${step.ms} ms`;
}

async function publishPgn(plan, task, replay, result, timeline) {
    const name = basename(task.file, '.json');
    const annotations = Object.fromEntries(timeline.map(step => [step.ply, scoreAnnotation(step)]));
    await publish(join(plan.output, name + '.pgn'), exportPgn(JSON.stringify({ ...replay, annotations, result }), name));
}

async function recoverCompleted(plan, task, signal) {
    const record = await optionalJson(join(plan.output, task.file));
    if (!record) return null;
    const { learning, ...replay } = record;
    const { game, moves } = await restoreLine(plan, task, learning.timeline, signal);
    const outcome = gameResult(game, new Set(input(game).banned), learning.timeline.length, plan.maxPlies);
    assert.ok(outcome, 'saved game has no final result: ' + task.file);
    const summary = summaryFor(task, outcome);
    assert.deepEqual(replay, replayFor(task.opening, game, moves), 'saved moves disagree with timeline');
    if (learning.replayFile) {
        summary.replayFile = basename(task.file, '.json') + '.replay.json';
        assert.equal(learning.replayFile, summary.replayFile);
        assert.deepEqual(await optionalJson(join(plan.output, summary.replayFile)), replay, 'saved replay mismatch');
    }
    const { timeline, ...metadata } = learning;
    assert.deepEqual(metadata, { ...summary, phase: task.opening.phase, players: plan.players,
        prefixPlies: task.opening.moves.length }, 'saved metadata disagrees with plan');
    // Recover a missing companion after an interrupted publish, leaving existing notes intact.
    try {
        await access(join(plan.output, basename(task.file, '.json') + '.pgn'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await publishPgn(plan, task, replay, outcome.result, learning.timeline);
    }
    return summary;
}

async function playGame(plan, task, signal, lookups) {
    const sessions = new Map();
    try {
        return await playLine(plan, task, signal, lookups, sessions);
    } finally {
        for (const session of sessions.values()) session.close();
    }
}

async function playLine(plan, task, signal, lookups, sessions) {
    const { opening, pairId, red, file } = task;
    const checkpoint = join(plan.output, '.checkpoints', file);
    const saved = plan.resume ? await optionalJson(checkpoint) : null;
    if (saved) {
        assert.equal(saved.pairId, pairId, 'checkpoint belongs to a different pair');
        assert.equal(saved.red, red, 'checkpoint belongs to a different game');
    }
    const timeline = saved ? saved.timeline : [];
    const { game, moves } = await restoreLine(plan, task, timeline, signal);
    const persist = () => publish(checkpoint, JSON.stringify({ pairId, red, openingId: opening.id,
        updatedAt: new Date().toISOString(), timeline }));
    if (plan.resume && !saved) await persist();
    let outcome;
    while (!outcome) {
        signal.throwIfAborted();
        const state = input(game);
        const bans = new Set(state.banned);
        const playable = playableMoves(game, bans, plan.diversityPlies ? 100 : plan.version >= 3 || plan.scoreForcedMoves ? 2 : 1);
        outcome = gameResult(game, bans, timeline.length, plan.maxPlies, playable);
        if (outcome) break;
        if (await paused(plan)) return null;
        const turn = sideToMove(game);
        const board = encodeBoard(game);
        let report;
        if (plan.version >= 3 && playable.length === 1 && !plan.scoreForcedMoves) {
            report = { source: 'forced', code: playable[0] };
        } else {
            const reversible = plan.version >= 2 ? reversibleHistory(game.board, turn, game.history) : undefined;
            const competitor = plan.players[seat(turn, red)];
            const limits={...plan.search, ...competitor.search};
            const engine = competitor.engine ?? plan.engine;
            const extraBans = diversityBans(plan, task, timeline.length, playable);
            for (const key of extraBans) bans.add(key);
            const lookup = lookups.get(competitor.chessdb);
            if (lookup && reversible && !(plan.scoreForcedMoves && playable.length === 1) &&
                cloudBookPhase({board:game.board, ply:moves.length})) {
                const started = performance.now();
                const hit = await lookup({engine, board, turn, ply:moves.length, banned:[...bans], reversible, budget:limits.timeMs, signal});
                signal.throwIfAborted();
                if (hit) report = {source:hit.book, code:hit.move, bookMs:hit.elapsedMs};
                else limits.timeMs = Math.max(1, limits.timeMs - Math.ceil(performance.now() - started));
            }
            if (!report) {
                report = await search(engine, competitor, board, turn, limits, state, signal, reversible, extraBans, sessions);
                if (limits.recordPv) checkPv(report, game);
            }
        }
        checkedMove(game, report.code, bans);
        moves.push(moveRecord(turn, report.code));
        timeline.push({ ply: moves.length, board, turn, ...report });
        if (plan.resume) await persist();
    }
    const summary = summaryFor(task, outcome);
    const replay = replayFor(opening, game, moves);
    const learning = { ...summary, phase: opening.phase, players: plan.players, prefixPlies: opening.moves.length, timeline };
    let text = JSON.stringify({ ...replay, learning });
    // The mobile record reader limits text.length (UTF-16 code units).
    if (text.length > 512000) {
        const replayFile = basename(file, '.json') + '.replay.json';
        summary.replayFile = replayFile;
        learning.replayFile = replayFile;
        await publish(join(plan.output, replayFile), JSON.stringify(replay));
        text = JSON.stringify({ ...replay, learning });
    }
    await publish(join(plan.output, file), text);
    await publishPgn(plan, task, replay, outcome.result, timeline);
    if (plan.resume) await rm(checkpoint, { force: true });
    return summary;
}

function integer(name, n, min, max) {
    assert.ok(Number.isSafeInteger(n) && n >= min && n <= max, 'invalid ' + name);
}

async function openOutput(plan) {
    if (!plan.resume) {
        await mkdir(dirname(plan.output), { recursive: true });
        await mkdir(plan.output);
        return;
    }
    await mkdir(plan.output, { recursive: true });
    const hash = createHash('sha256');
    hash.update(JSON.stringify([plan.version, plan.search, plan.maxPlies, plan.players, plan.pairs,
        Boolean(plan.singleGamePerStart), Boolean(plan.scoreForcedMoves), plan.diversityPlies, plan.diversityChoices]));
    for (const path of [plan.engine, plan.players.a.weights, plan.players.b.weights, plan.players.a.nnue, plan.players.b.nnue,
        plan.players.a.engine, plan.players.b.engine]) {
        if (path) hash.update(createHash('sha256').update(await readFile(path)).digest());
    }
    const fingerprint = hash.digest('hex');
    const name = '.arena-plan.json';
    const marker = join(plan.output, name);
    const saved = await optionalJson(marker);
    if (saved) {
        assert.equal(saved.fingerprint, fingerprint, 'arena plan or engine changed since batch started');
    } else {
        const contents = await readdir(plan.output);
        assert.ok(contents.every(f => f === name + '.tmp'), 'cannot resume unrelated output directory');
        await publish(marker, JSON.stringify({ version: 1, fingerprint }));
    }
    await mkdir(join(plan.output, '.checkpoints'), { recursive: true });
}

async function runPlan(plan, controller) {
    assert.ok([1, 2, 3].includes(plan.version), 'unsupported arena plan');
    assert.ok(isAbsolute(plan.engine) && isAbsolute(plan.output), 'engine and output must be absolute');
    await access(plan.engine);
    const lookups = new Map();
    for (const limits of [plan.search, plan.players.a.search, plan.players.b.search]) {
        for (const name of [...Object.keys(searchModeFlags), 'recordPv', 'persistent']) {
            if (limits?.[name] !== undefined) assert.equal(typeof limits[name], 'boolean', 'invalid ' + name);
        }
    }
    for (const key of ['a', 'b']) {
        const player = plan.players[key];
        assert.ok(typeof player.name === 'string' && player.name.length, 'missing player name');
        if (player.chessdb !== undefined) {
            assert.ok(['https', 'http'].includes(player.chessdb), 'invalid player chessdb transport');
            if (plan.version >= 2 && !lookups.has(player.chessdb)) lookups.set(player.chessdb, createBookLookup(player.chessdb));
        }
        if (player.engine != null) {
            assert.ok(isAbsolute(player.engine), 'player engine must be an absolute path');
            await access(player.engine);
        }
        if (player.weights !== null) {
            assert.ok(isAbsolute(player.weights), 'weights must be an absolute path or null');
            await access(player.weights);
        }
        if (player.nnue != null) {
            assert.ok(player.weights === null && isAbsolute(player.nnue), 'nnue requires an absolute model path and null weights');
            await access(player.nnue);
        }
    }
    integer('depth', plan.search.depth, 1, 64);
    integer('timeMs', plan.search.timeMs, 1, 2147468647);
    integer('threads', plan.search.threads, 1, 32);
    integer('concurrency', plan.concurrency, 1, Number.MAX_SAFE_INTEGER);
    integer('maxPlies', plan.maxPlies, 1, 4096);
    for (const option of ['resume', 'singleGamePerStart', 'scoreForcedMoves']) {
        if (plan[option] !== undefined) assert.equal(typeof plan[option], 'boolean', 'invalid ' + option);
    }
    if (plan.diversityPlies !== undefined) integer('diversityPlies', plan.diversityPlies, 0, plan.maxPlies);
    if (plan.diversityChoices !== undefined) integer('diversityChoices', plan.diversityChoices, 1, 100);
    if (plan.pauseFile !== undefined) assert.ok(plan.resume && isAbsolute(plan.pauseFile), 'invalid pauseFile');
    assert.ok(Array.isArray(plan.pairs) && plan.pairs.length, 'no openings');
    const pairIds = new Set();
    const tasks = [];
    for (const [i, { id, opening }] of plan.pairs.entries()) {
        assert.ok(typeof id === 'string' && id.length && !pairIds.has(id), 'invalid or duplicate pair id');
        pairIds.add(id);
        for (const key of ['id', 'group']) assert.ok(typeof opening[key] === 'string' && opening[key].length, 'missing opening ' + key);
        assert.ok(['opening', 'middlegame', 'endgame'].includes(opening.phase), 'invalid phase');
        assert.ok(Array.isArray(opening.moves) && opening.moves.length + plan.maxPlies <= 4096, 'invalid opening moves or record limit');
        const seats = plan.singleGamePerStart ? [i % 2 === 0 ? 'a' : 'b'] : ['a', 'b'];
        for (const red of seats) tasks.push({ pairId: id, opening, red, file: `pair-${String(i+1).padStart(5, '0')}-red-${red}.json` });
    }
    await openOutput(plan);
    const games = Array(tasks.length);
    let publishing = Promise.resolve();
    function publishSummary() {
        publishing = publishing.then(async () => {
            const records = games.filter(Boolean);
            const summary = { version: 1, search: plan.search, players: plan.players, games: records };
            if (plan.resume) {
                summary.totalGames = tasks.length;
                summary.complete = records.length === tasks.length;
            }
            await publish(join(plan.output, 'summary.json'), JSON.stringify(summary, null, 2));
        });
        return publishing;
    }
    if (plan.resume) {
        for (const [i, task] of tasks.entries()) {
            games[i] = await recoverCompleted(plan, task, controller.signal);
            if (games[i]) await rm(join(plan.output, '.checkpoints', task.file), { force: true });
        }
        await publishSummary();
    }
    let cursor = 0;
    async function worker() {
        while (cursor < tasks.length && !controller.signal.aborted) {
            const i = cursor++;
            try {
                if (games[i]) continue;
                if (await paused(plan)) break;
                games[i] = await playGame(plan, tasks[i], controller.signal, lookups);
                if (!games[i]) break;
                if (plan.resume) {
                    await publishSummary();
                    console.log(`${games.filter(Boolean).length}/${tasks.length} games finished: ${tasks[i].file}`);
                }
            } catch (error) {
                controller.abort(error);
                throw error;
            }
        }
    }
    await Promise.allSettled(Array.from({ length: Math.min(plan.concurrency, tasks.length) }, worker));
    controller.signal.throwIfAborted();
    if (!plan.resume) await publishSummary();
    console.log(`${games.filter(Boolean).length}/${tasks.length} arena games in ${plan.output}`);
}

try {
    if (process.argv[2] === '--historical-starts') {
        const [, , , standard, ...paths] = process.argv;
        let stride = 4;
        if (paths[0] === '--stride') {
            stride = Number(paths.splice(0, 2)[1]);
            integer('historical sampling stride', stride, 1, Number.MAX_SAFE_INTEGER);
        }
        const starts = [];
        for (const path of paths) starts.push(...await historicalStarts(path, standard, stride));
        console.log(JSON.stringify(starts));
    } else {
        const supervised = process.argv.length === 5 && process.argv[4] === '--supervised';
        if ((process.argv.length !== 4 && !supervised) || process.argv[2] !== '--plan')
            throw Error('Usage: node scripts/learning/arena.mjs --plan plan.json [--supervised]');
        const text = await readFile(process.argv[3], 'utf8');
        const plan = JSON.parse(text.replace(/^\uFEFF/, ''));
        const controller = new AbortController();
        const abort = () => controller.abort(new Error('batch supervisor disconnected'));
        if (supervised) {
            assert.ok(plan.resume, '--supervised requires a resumable plan');
            process.stdin.once('end', abort).once('error', abort).resume();
        }
        try {
            await runPlan(plan, controller);
        } finally {
            if (supervised) {
                process.stdin.off('end', abort).off('error', abort).pause();
                process.stdin.unref?.();
            }
        }
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
