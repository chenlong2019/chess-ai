// 在临时目录里编译可切换估值的 C++ 程序。逐手核对记录，不写入正式引擎或基准数据。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createOpenGame, nativeInput, playMove, positionForAI } from '../../../modules/jieqi-engine/release/v2.1.0/jieqi.mjs';

// 只在叶子估值换参数。走法排序与搜索条件用原值，避免排序改变同分着法。
const variants = {
  base: [200, 200, 0], lift: [260, 230, 0], active: [200, 200, 1], both: [260, 230, 1],
  high: [300, 270, 0], ele: [230, 260, 0], low: [170, 160, 0],
};
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const revision = '8d3d91ee1b84c6b72e4b1adf8c228198eac4ade7';
const [sample = '1', parallel = '4'] = process.argv.slice(2);
const count = sample === 'all' ? 256 : Number(sample), jobs = Number(parallel);
assert.ok(Number.isInteger(count) && count >= 1 && count <= 256 && Number.isInteger(jobs) && jobs > 0 && jobs <= 16);
const records = readFileSync(new URL('values.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
const games = records.filter(g => g.seed < (g.depthLimit === 3 ? 262200 : 481276) + count);
assert.equal(games.length, 12 * Math.min(count, 64) + 4 * count);

function compile(exe, cpp) {
  // 全明评估和搜索都已迭代。历史实验只编译当时的源码，不依赖当前工作树。
  for (const name of ['Jieqi.hpp', 'Model.hpp', 'Search.hpp', 'Rules.cpp', 'Evaluation.cpp', 'Search.cpp', 'DeepSearch.cpp', 'Protocol.cpp']) {
    const source = execFileSync('git', ['show', `${revision}:modules/jieqi-engine/cpp/${name}`], { cwd: repo, windowsHide: true });
    writeFileSync(join(cpp, name), source);
  }
  let source = readFileSync(join(cpp, 'Evaluation.cpp'), 'utf8');
  function replace(key, value) {
    assert.equal(source.split(key).length, 2, `历史源码与实验版本不匹配 ${key}`);
    source = source.replace(key, value);
  }
  replace('int moves = 0;', 'int moves = 0, pressure = 0;');
  replace('if (board[to]) attacks[to] |= bit;', `
    if (palace && (piece.kind == Advisor || piece.kind == Elephant) && to % 9 >= 3 && to % 9 <= 5) {
      const int row = piece.red ? to / 9 : 9 - to / 9;
      if (row <= 2) pressure += 12;
      if (row >= 7) pressure += 4;
    }
    if (board[to]) attacks[to] |= bit;`);
  replace('score.fixed += bit == 1 ? bonus : -bonus;', 'bonus += pressure; score.fixed += bit == 1 ? bonus : -bonus;');
  replace('* Material[piece.kind] * factor;', '* (piece.kind == Advisor ? advisor : piece.kind == Elephant ? elephant : Material[piece.kind]) * factor;');
  const input = `#include <iostream>
    static int advisor, elephant, palace;
    ${source}
    int main() {
      std::ios::sync_with_stdio(false);
      std::string request;
      while (std::cin >> advisor >> elephant >> palace && std::getline(std::cin, request)) {
        std::cout << jieqi::analyze(request, true) << std::endl;
      }
    }`;
  execFileSync(process.env.CXX || 'g++', ['-std=c++17', '-O3', '-DNDEBUG', '-I', cpp,
    ...(process.platform === 'win32' ? ['-static'] : []), ...['Rules', 'Search', 'DeepSearch', 'Protocol'].map(f => join(cpp, f + '.cpp')),
    '-x', 'c++', '-', '-o', exe], { input, windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] });
}

let next = 0, checked = 0, stopped = false;
async function worker(exe) {
  const child = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const finished = once(child, 'close');
  try {
    while (!stopped && next < games.length) {
      const { seed, side, moves, name, depthLimit, end } = games[next++];
      let s = seed;
      let g = createOpenGame(() => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32));
      for (const move of moves) {
        const weights = variants[g.turn === side ? name : 'base'];
        const timeMs = depthLimit === 3 ? 5000 : 30000;
        const input = nativeInput(positionForAI(g), { maxDepth: depthLimit, timeMs });
        child.stdin.write(weights.join(' ') + ' ' + input);
        const line = await lines.next();
        assert.ok(!line.done, '实验引擎意外退出');
        const { best, complete, depth, elapsedMs, stats, engineVersion } = JSON.parse(line.value);
        assert.ok(best && complete && engineVersion === '2.1.0' && stats.chanceCuts === 0);
        assert.ok(depth === depthLimit || elapsedMs < timeMs - 8, '固定深度复算触发超时，请减少并发数');
        assert.deepEqual([best.from, best.to], move, `${name} ${side} ${seed} 第 ${g.moves.length + 1} 手`);
        g = playMove(g, ...move).game;
        ++checked;
      }
      assert.equal(g.result?.reason, end);
    }
  } catch (error) {
    stopped = true;
    throw error;
  } finally {
    child.stdin.end();
    const [code] = await finished;
    assert.equal(code, 0);
  }
}

const temp = mkdtempSync(join(tmpdir(), 'jieqi-v21-values-'));
try {
  const exe = join(temp, process.platform === 'win32' ? 'values.exe' : 'values');
  compile(exe, temp);
  const workers = await Promise.allSettled(Array.from({ length: Math.min(jobs, games.length) }, () => worker(exe)));
  for (const result of workers) if (result.status === 'rejected') throw result.reason;
  console.log(`已独立重算 ${games.length} 盘共 ${checked} 手，所有着法与记录一致。`);
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
