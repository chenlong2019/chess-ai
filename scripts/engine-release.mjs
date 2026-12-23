import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, globSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { unzipSync } from 'fflate';

const project = fileURLToPath(new URL('../', import.meta.url));
const games = {
  xiangqi: {
    releaseDir: 'modules/xiangqi-engine/release/xiangqi',
    target: 'chess-cpp', jsDir: 'src/xiangqi/engine', cppDir: 'modules/xiangqi-engine',
    exports: ['chess-ai.js', 'ChessPieceRule.js', 'repetition.js', 'draw.js', 'selfplay-opening.js'],
    inputs: ['src/xiangqi/engine', 'modules/xiangqi-engine/src', 'modules/xiangqi-engine/cli',
      'modules/xiangqi-engine/CMakeLists.txt', 'modules/xiangqi-engine/tests/eval_bench.cpp'],
  },
  jieqiv2: {
    releaseDir: 'modules/jieqi-engine/release/jieqiv2',
    target: 'jieqiv2-ai', jsDir: 'modules/jieqiv2-engine', cppDir: 'modules/jieqiv2-engine',
    exports: ['js/engine.ts'],
    inputs: [
      ...['include', 'src', 'cli', 'js', 'CMakeLists.txt'].map(name => `modules/jieqiv2-engine/${name}`),
      'modules/jieqi-engine/rules.ts',
      ...['evaluation', 'openEvaluation', 'limits', 'moveOrder', 'probability'].map(name => `modules/jieqi-engine/ai/${name}.ts`),
      ...['Jieqi.hpp', 'Model.hpp', 'Search.hpp', 'Rules.cpp', 'Evaluation.cpp', 'OpenEvaluation.cpp',
        'Search.cpp', 'DeepSearch.cpp']
        .map(name => `modules/jieqi-engine/cpp/${name}`),
    ],
  },
  jieqi: {
    releaseDir: 'modules/jieqi-engine/release',
    target: 'jieqi-ai', jsDir: 'modules/jieqi-engine', cppDir: 'modules/jieqi-engine',
    exports: ['ai/engine.ts', 'ai/native.ts', 'ai/match.ts', 'rules.ts'],
    inputs: ['modules/jieqi-engine/ai', 'modules/jieqi-engine/rules.ts', 'modules/jieqi-engine/cpp',
      'modules/jieqi-engine/cli', 'modules/jieqi-engine/CMakeLists.txt'],
  },
};
const usage = `npm run engine:release -- <命令>
  list | verify | check | checkpoint  [xiangqi|jieqi|jieqiv2]
  save  <xiangqi|jieqi|jieqiv2> <X.Y.Z> "变更说明" [--ref <Git 提交号>]`;
const hash = data => createHash('sha256').update(data).digest('hex');
const isWindows = process.platform === 'win32';
const execute = (file, args, options = {}) => execFileSync(file, args, {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, ...options,
});

function versionOf(value) {
  if (!/^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(value)) throw Error('版本号须为 X.Y.Z');
  return value.replace(/^v/, '');
}

// Freeze both inputs before compiling. Ignore differences in Git checkout line endings.
function sources(root, game, ref) {
  const { inputs } = games[game];
  const git = (...args) => execute('git', args, { cwd: root });
  let files, source;
  if (ref) {
    if (!/^[a-f0-9]{7,40}$/i.test(ref)) throw Error('需要 Git 提交号');
    const commit = git('rev-parse', '--verify', `${ref}^{commit}`).toString().trim();
    files = unzipSync(git('archive', '--format=zip', commit, '--', ...inputs));
    source = { kind: 'git', commit };
  } else {
    source = { kind: 'working-tree' };
    try { source.baseCommit = git('rev-parse', '--verify', 'HEAD').toString().trim(); } catch { /* 可在无 Git 的目录构建 */ }
    files = {};
    for (const input of inputs) {
      const pattern = lstatSync(join(root, input)).isDirectory() ? `${input}/**/*` : input;
      for (const path of globSync(pattern, { cwd: root })) {
        const name = path.replaceAll('\\', '/');
        if (lstatSync(join(root, name)).isFile()) files[name] = readFileSync(join(root, name));
      }
    }
  }
  const entries = Object.keys(files).sort()
    .filter(name => /\.(js|ts|cpp|hpp|h|cc|inl)$|\/CMakeLists\.txt$/.test(name))
    .map(name => {
      if (!name.split('/').every(part => /^[\w-][\w.-]*$/.test(part))) throw Error(`非法源码路径 ${name}`);
      return [name, Buffer.from(files[name]).toString('utf8').replaceAll('\r\n', '\n')];
    });
  return { entries, source, sourceSha256: hash(JSON.stringify(entries)) };
}

function compile(game, work, output, snapshot) {
  const spec = games[game];
  for (const [name, data] of snapshot.entries) {
    mkdirSync(dirname(join(work, name)), { recursive: true });
    writeFileSync(join(work, name), data);
  }
  const js = `${game}.mjs`, cpp = spec.target + (isWindows ? '.exe' : '');
  buildSync({
    stdin: { contents: spec.exports.map(file => `export * from './${file}'`).join('\n'), resolveDir: join(work, spec.jsDir) },
    bundle: true, minify: true, format: 'esm', platform: 'neutral', target: 'es2022', tsconfigRaw: {},
    logLevel: 'silent', outfile: join(output, js),
  });
  const build = join(work, 'build');
  const flags = ['-DCMAKE_BUILD_TYPE=Release'];
  if (game === 'xiangqi') {
    flags.push('-DBUILD_TESTING=OFF', '-DXIANGQI_NATIVE_POPCNT=OFF', '-DCMAKE_DISABLE_FIND_PACKAGE_Git=ON',
      `-DXIANGQI_GIT_COMMIT=${snapshot.source.commit ?? `worktree-${snapshot.sourceSha256.slice(0, 12)}`}`);
  }
  if (isWindows) flags.push('-G', 'Ninja', '-DCMAKE_EXE_LINKER_FLAGS=-static -s -Wl,--no-insert-timestamp');
  const cmake = args => execute('cmake', args, { cwd: work, stdio: 'inherit' });
  cmake(['-S', join(work, spec.cppDir), '-B', build, ...flags]);
  cmake(['--build', build, '--target', spec.target, '--config', 'Release', '--parallel', '4']);
  const exe = [join(build, cpp), join(build, 'Release', cpp)].find(path => existsSync(path));
  if (!exe) throw Error(`未找到编译产物 ${cpp}`);
  copyFileSync(exe, join(output, cpp));
  return [js, cpp];
}

// Run only the newly built files. Listing and verifying history never runs archived code.
async function smoke(game, folder, [js, cpp]) {
  const engine = await import(pathToFileURL(join(folder, js)).href);
  const native = (args, input) => execute(join(folder, cpp), args, {
    cwd: folder, timeout: 20000, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8', input,
  });
  if (game === 'xiangqi') {
    const board = engine.INITIAL_RED_BOTTOM_BOARD.map(row => row.slice());
    // Search uses red at the bottom. ChessPieceRule expects red at the top.
    const rules = board.slice().reverse();
    const legal = (x, y, u, v) => engine.canMove(rules, 9 - y, x, 9 - v, u);
    const move = engine.chineseChessAI(board, true, { book: false, maxDepth: 2, timeLimit: 3000 });
    assert.ok(legal(move.fx, move.fy, move.tx, move.ty), '象棋 JS 着法非法');
    const best = /^bestmove ([0-8])([0-9])([0-8])([0-9]) /.exec(native(['search', 'start', 'red', '2', '0', '1', '--fixed-depth']));
    assert.ok(best && legal(...best.slice(1).map(Number)), '象棋 C++ 着法非法');
  } else if (game === 'jieqiv2') {
    const view = engine.observe(engine.createPublicGame());
    const jsResult = engine.analyze(view, { iterations: 128 });
    const cppResult = JSON.parse(native(['--analyze', '--iterations', '128'], engine.nativeInput(view)));
    for (const result of [jsResult, cppResult]) {
      assert.equal(result.simulations, 128);
      assert.equal(result.candidates.length, 44);
      assert.ok(engine.legalTargets(view, result.best.from).includes(result.best.to), 'JQ2 开局搜索失败');
    }
  } else {
    const position = engine.positionForAI(engine.createPublicGame());
    const options = { maxDepth: 2, timeMs: 10000 };
    const jsResult = engine.analyze(position, { ...options, now: () => 0 });
    const cppResult = JSON.parse(native(['--analyze'], engine.nativeInput(position, options)));
    for (const result of [jsResult, cppResult]) {
      assert.ok(result.complete && engine.legalTargets(position, result.best.from).includes(result.best.to), '揭棋开局搜索失败');
    }
  }
}

function history(folder, game) {
  if (!existsSync(folder)) return [];
  const path = join(folder, 'index.json');
  const records = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
  const folders = readdirSync(folder).filter(name => name.startsWith('v')).sort();
  assert.deepEqual(folders, records.map(item => `v${versionOf(item.version)}`).sort(), `${game} 版本目录与索引不一致`);
  for (const [i, record] of records.entries()) {
    if (i && compareVersions(record.version, records[i - 1].version) <= 0) throw Error(`${game} 版本顺序异常`);
    const dir = join(folder, `v${record.version}`);
    const exe = games[game].target + (record.platform === 'win32' ? '.exe' : '');
    const files = [`${game}.mjs`, exe].sort();
    assert.deepEqual(readdirSync(dir).sort(), files, `${dir} 需要且仅保留 JS 和 C++ 两个编译产物`);
    for (const file of files) {
      const path = join(dir, file);
      if (!lstatSync(path).isFile() || hash(readFileSync(path)) !== record.sha256[file]) throw Error(`${path} 校验失败`);
    }
  }
  return records;
}

function compareVersions(a, b) {
  return a.localeCompare(b, 'en', { numeric: true });
}

function nextPatch(latest) {
  if (!latest) return '1.0.0';
  return versionOf(latest.replace(/\d+$/, n => String(Number(n) + 1)));
}

async function savePair(folder, game, records, version, note, snapshot) {
  const destination = join(folder, `v${version}`);
  const index = join(folder, 'index.json');
  const work = mkdtempSync(join(tmpdir(), 'chess-compile-'));
  const temp = mkdtempSync(join(folder, '.build-'));
  try {
    const files = compile(game, work, temp, snapshot);
    await smoke(game, temp, files);
    const record = {
      version, note, builtAt: new Date().toISOString(), platform: process.platform, arch: process.arch,
      source: snapshot.source, sourceSha256: snapshot.sourceSha256,
      sha256: Object.fromEntries(files.map(name => [name, hash(readFileSync(join(temp, name)))])),
    };
    // Serialize publication only. A failed build never replaces the last good pair.
    const pending = index + '.next';
    writeFileSync(pending, JSON.stringify([...records, record], null, 2) + '\n', { flag: 'wx' });
    try {
      assert.deepEqual(history(folder, game), records, '归档期间版本已更新，请重试');
      if (existsSync(destination)) throw Error(`拒绝覆盖 ${destination}`);
      renameSync(temp, destination);
      try { renameSync(pending, index); } catch (error) {
        renameSync(destination, temp);
        throw error;
      }
    } finally { rmSync(pending, { force: true }); }
    console.log(`${game} v${version} 已通过开局测试并保存 ${files.join(' 和 ')}`);
  } finally {
    for (const [dir, parent, prefix] of [[temp, folder, '.build-'], [work, tmpdir(), 'chess-compile-']]) {
      if (dirname(dir) === resolve(parent) && dir.startsWith(join(parent, prefix))) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

export async function run(args, root = project) {
  const [command = 'list', game, input, note, flag, ref] = args;
  if (game !== undefined && !Object.hasOwn(games, game)) throw Error(usage);
  if (command === 'save') {
    if (!note?.trim() || !(args.length === 4 || (args.length === 6 && flag === '--ref' && ref))) throw Error(usage);
  } else if (!['list', 'verify', 'check', 'checkpoint'].includes(command) || args.length > 2) throw Error(usage);
  for (const key of game ? [game] : Object.keys(games)) {
    const folder = join(root, games[key].releaseDir);
    const records = history(folder, key), latest = records.at(-1)?.version;
    if (command === 'list') {
      for (const entry of records) console.log(`${key} v${entry.version}  ${entry.platform}-${entry.arch}  ${entry.note}`);
      continue;
    }
    if (command === 'verify' || command === 'check') {
      if (!latest) throw Error(`${key} 尚未归档`);
      if (command === 'check' && records.at(-1).sourceSha256 !== sources(root, key).sourceSha256) {
        throw Error(`${key} 算法已变化，请验证后保存新版本`);
      }
      console.log(`${key} 共 ${records.length} 版校验通过${command === 'check' ? `，当前算法与 v${latest} 一致` : ''}`);
      continue;
    }
    const version = command === 'save' ? versionOf(input) : nextPatch(latest);
    if (latest && compareVersions(version, latest) <= 0) throw Error(`请使用高于 v${latest} 的新版本号，禁止覆盖旧版`);
    const snapshot = sources(root, key, ref);
    if (latest && records.at(-1).sourceSha256 === snapshot.sourceSha256) {
      if (command === 'save') throw Error(`${key} 与 v${latest} 源码一致，无需重复归档`);
      console.log(`${key} v${latest} 已保存当前算法，无需重复归档`);
      continue;
    }
    mkdirSync(folder, { recursive: true });
    await savePair(folder, key, records, version, note?.trim() ?? '大改前的工作区版本', snapshot);
  }
}

if (import.meta.main) {
  try { await run(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
