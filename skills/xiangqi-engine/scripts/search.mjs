import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ruleHistoryArgs } from '../../../scripts/cpp-rule-history.mjs';

const run = promisify(execFile);
const binaryName = process.platform === 'win32' ? 'chess-cpp.exe' : 'chess-cpp';
const localEngine = fileURLToPath(new URL('../../../modules/xiangqi-engine/build/release/' + binaryName, import.meta.url));
const resultPattern = /^bestmove (none|[0-8][0-9][0-8][0-9]) score (-?\d+) depth (\d+) nodes (\d+) ms (\d+) threads (\d+)$/;

function integer(name, value, min, max) {
    if (!Number.isInteger(value) || value < min || value > max) throw Error(`${name} 必须在 ${min} 到 ${max} 之间`);
}

function searchRoot({ board, turn, reversible, quietPlies }) {
    const encoded = board.map(rank => rank.map(piece => piece.toString(16)).join('')).join('/');
    const offset = quietPlies - reversible.moves.length;
    if (offset === 0) return { board: encoded, turn, args: ruleHistoryArgs(reversible, quietPlies) };
    // FEN can supply a clock but no earlier boards. Replay just the known
    // suffix from its true origin with the clock it had before its first move.
    return {
        board: reversible.origin, turn: reversible.first,
        args: [...ruleHistoryArgs(undefined, offset), ...reversible.moves.flatMap(code => ['--play', code])],
    };
}

export async function analyzePosition(position, {
    timeMs = 5000, depth = 32, threads = 1, top = 1, only, nnue,
    engine = process.env.CHESS_CPP_EXE || localEngine,
} = {}) {
    integer('timeMs', timeMs, 50, 60000);
    integer('depth', depth, 1, 64);
    integer('threads', threads, 1, 32);
    integer('top', top, 1, 5);
    const { turn, terminal, legal, bans } = position;
    const allowed = new Map(legal.map(move => [move.code, move]));
    if (only !== undefined && (!allowed.has(only) || top !== 1)) {
        throw Error('单着分析需要指定当前合法着法，并将 top 设为 1');
    }
    const excluded = new Set(bans);
    if (only !== undefined) for (const move of legal) if (move.code !== only) excluded.add(move.code);
    const candidates = [];
    const report = {
        engine: 'chess-cpp', evaluator: nnue ? basename(nnue) : 'classical', budgetMs: timeMs,
        elapsedMs: 0, terminal, candidates,
    };
    if (terminal) return report;
    if (!allowed.size) throw Error('局面没有合法着法，缺少终局裁决');
    const root = searchRoot(position);
    const count = Math.min(top, allowed.size);
    const started = performance.now();
    for (let index = 0; index < count; index++) {
        const remaining = timeMs - (performance.now() - started);
        const allocatedMs = Math.floor(remaining / (count - index));
        if (allocatedMs < 1) break;
        const args = ['search', root.board, root.turn, String(depth), String(allocatedMs), String(threads), ...root.args];
        if (nnue) args.push('--nnue', nnue);
        for (const code of excluded) args.push('--ban', code);
        let stdout, stderr;
        try {
            ({ stdout, stderr } = await run(engine, args, { windowsHide: true, timeout: allocatedMs + 2000, maxBuffer: 16384 }));
        } catch (error) {
            if (error.code === 'ENOENT') {
                throw Error(`找不到 C++ 引擎 ${engine}；请在棋谱项目根目录运行 npm run engine:build，或设置 CHESS_CPP_EXE`);
            }
            throw Error(error.stderr?.trim() || error.message, { cause: error });
        }
        const match = resultPattern.exec(stdout.trim());
        if (!match) throw Error('C++ 搜索结果格式无效');
        const [, code, score, completedDepth, nodes, ms, workers] = match;
        if (!allowed.has(code) || excluded.has(code)) throw Error(`C++ 返回了当前候选以外的着法：${code}`);
        // At depth zero the engine's fallback score can be the static root
        // evaluation. Don't present it as a search score for this candidate.
        const proof = /^endgame-proof distance (none|\d+)\r?$/m.exec(stderr);
        const scored = Boolean(proof) || Number(completedDepth) > 0;
        const scoreTurn = scored ? Number(score) : null;
        const scoreRed = scoreTurn === null || turn === 'red' ? scoreTurn : -scoreTurn;
        candidates.push({
            ...allowed.get(code), scoreTurn, scoreRed, depth: Number(completedDepth), nodes: Number(nodes),
            ...(proof ? { graph: { distance: proof[1] === 'none' ? null : Number(proof[1]) } } : {}),
            elapsedMs: Number(ms), allocatedMs, threads: Number(workers),
        });
        excluded.add(code);
    }
    report.elapsedMs = Math.round(performance.now() - started);
    return report;
}
