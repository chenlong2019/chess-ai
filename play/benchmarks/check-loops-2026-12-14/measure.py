"""Rebuild three single-threaded probes in a temporary directory and check the raw counts."""
import argparse
import gzip
import io
import json
import os
import shutil
import subprocess
import tempfile
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
ENGINE = Path('modules/xiangqi-engine')
BASE = 'b6b91d0ce0a4bbc0f15a365de1247f2ab2ae0100'

# Keep the observer independent of the engine's repetition code. An even ply
# ending with a quiet reply means the attacker was the root side. Exclude
# null-move subtrees from the distinct position count, and prevent cycles
# spanning a null move. A nested loop does not count its descendants twice.
PROBE = r'''
struct Observed { std::uint64_t hash; bool checked; };
thread_local std::vector<Observed> trail;
thread_local std::vector<std::uint64_t> boards;
thread_local std::size_t nullFloor = 0;
thread_local bool inLoop = false;
thread_local std::uint64_t loopVisits = 0;
struct ObserveVisit {
    bool previous = inLoop;
    ObserveVisit(int ply, const Position& p, bool checked) {
        const auto n = trail.size();
        if (!nullFloor) boards.push_back(p.hash);
        if (!(ply & 1) && !checked && n >= nullFloor + 4 && trail[n-4].hash == p.hash
            && !trail[n-4].checked && trail[n-3].checked && !trail[n-2].checked && trail[n-1].checked)
            inLoop = true;
        loopVisits += inLoop;
        trail.push_back({p.hash, checked});
    }
    ~ObserveVisit() { trail.pop_back(); inLoop = previous; }
};
'''
BEGIN = '''    for (const auto& step : options.reversibleHistory)
        trail.push_back({step.before.hash, step.before.check(step.before.turn)});
    trail.push_back({root.hash, root.check(root.turn)});
'''
END = r'''
    std::sort(boards.begin(), boards.end());
    auto last = std::unique(boards.begin(), boards.end());
    std::fprintf(stderr, "%zu %zu %llu\n", boards.size(), std::size_t(last - boards.begin()),
                 static_cast<unsigned long long>(loopVisits));'''


def instrument(file):
    code = file.read_text(encoding='utf8')
    call = '    auto result=searchSelected(root,options,moves,shared,learned?&options.weights:nullptr);'
    null = 'const int nullScore=-visit(childDepth,-beta,-beta+1,ply+1,quietPly+1,false);'
    changes = [('#include <thread>', '#include <thread>\n#include <cstdio>'),
               ('using Clock=', PROBE + 'using Clock='),
               ('++nodes;', '++nodes;\n        ObserveVisit observe(ply,pos,checked);'),
               (null, 'const auto saved = nullFloor; nullFloor = trail.size();\n            ' + null +
                '\n            nullFloor = saved;'),
               (call, BEGIN + call + END)]
    for old, new in changes:
        if code.count(old) != 1:
            raise ValueError(f'Unexpected source near {old}')
        code = code.replace(old, new)
    file.write_text(code, encoding='utf8')


def build(version, tmp, jobs):
    project = tmp / ENGINE
    paths = ('CMakeLists.txt', 'src', 'cli', 'tests')
    if version == 'after':
        project.mkdir(parents=True)
        shutil.copyfile(ROOT / ENGINE / paths[0], project / paths[0])
        for name in paths[1:]:
            shutil.copytree(ROOT / ENGINE / name, project / name)
    else:
        archive = subprocess.check_output(['git', 'archive', '--format=zip', BASE,
                                           *[(ENGINE / path).as_posix() for path in paths]], cwd=ROOT)
        with zipfile.ZipFile(io.BytesIO(archive)) as files:
            files.extractall(tmp)
        if version == 'v1':
            subprocess.run(['git', 'apply', HERE / 'v1.patch'], cwd=tmp, check=True)
    instrument(project / 'src/search.cpp')
    out = tmp / 'build'
    subprocess.run(['cmake', '-S', project, '-B', out, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release',
                    '-DBUILD_TESTING=OFF'], check=True)
    subprocess.run(['cmake', '--build', out, '--target', 'chess-cpp', '-j', str(jobs)], check=True)
    return out / ('chess-cpp.exe' if os.name == 'nt' else 'chess-cpp')


def verify(exe, case, row, fixed_nodes):
    board = [list(rank) for rank in case['origin'].split('/')]
    side = case['first']
    line = case['moves'][:len(case['moves']) - row.get('offset', 0)]
    for code in line:
        x, y, u, v = map(int, code)
        board[v][u], board[y][x] = board[y][x], '0'
        side = 'black' if side == 'red' else 'red'
    history = ','.join([case['origin'], case['first'], ''.join(line) or '-'])
    args = [exe, 'search', '/'.join(''.join(r) for r in board), side, '32' if fixed_nodes else '8',
            '0', '1', '--fixed-depth', '--reversible', history, '--diagnostics', 'deep']
    if fixed_nodes:
        args += ['--nodes', '262144']
    proc = subprocess.run(args, env={**os.environ, 'CHESS_CPP_STABLE_ROOT': '1', 'CHESS_CPP_SKIP_ROOT_GRAPH': '1'},
                          capture_output=True, text=True, check=True, timeout=120)
    report = json.loads(proc.stdout)
    result = report['result']
    non_null, unique, loop = map(int, proc.stderr.split())
    got = dict(move=result['bestMove'], depth=result['completedDepth'], score=result['score'],
               pv=result['pv'], nodes=result['nodes'], nonNull=non_null, unique=unique, loopNodes=loop,
               verify=sum(it['rootVerification']['nodes'] for it in report['iterations']),
               branch=sum(r['nodes'] for r in report['workers'][0]['roots'] if r['move'] == case['old']),
               iterationChanges=sum(bool(it['bestMoveChanged']) for it in report['iterations']))
    for key, value in got.items():
        if key in row and row[key] != value:
            raise ValueError((case['id'], row.get('offset'), key, row[key], value))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--jobs', type=int, default=3)
    parser.add_argument('--version', choices=['before', 'v1', 'after'])
    parser.add_argument('--shifted', action='store_true', help='Also check the earlier positions')
    args = parser.parse_args()
    with gzip.open(HERE / 'checks.json.gz') as f:
        data = json.load(f)
    cases = {t['id']: t for t in data['cases']}
    for v in [args.version] if args.version else data['versions']:
        with tempfile.TemporaryDirectory(prefix='xiangqi-probe-') as tmp, ThreadPoolExecutor(args.jobs) as pool:
            exe = build(v, Path(tmp), args.jobs)
            for mode in ('depth8', 'nodeLimit'):
                rows = [r for r in data[mode][v] if args.shifted or not r.get('offset')]
                work = [pool.submit(verify, exe, cases[r['i']], r, mode == 'nodeLimit') for r in rows]
                for result in work:
                    try:
                        result.result()
                    except Exception:
                        pool.shutdown(cancel_futures=True)
                        raise
                print(v, mode, 'verified', len(rows), flush=True)


if __name__ == '__main__':
    main()
