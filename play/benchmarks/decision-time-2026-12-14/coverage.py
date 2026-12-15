"""Replay the original single-worker visit limits offline, with board instrumentation in a throwaway build."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from experiment import ARMS, HERE, ROOT, bench, dump, positions, read

spec = importlib.util.spec_from_file_location('loops', HERE.parent / 'check-loops-2026-12-14/measure.py')
loops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(loops)

# Every command starts a fresh process. Count the whole tree including null searches for stopping,
# but keep only actual moves for distinct boards. Private comparisons start from the same root.
PROBE = r'''
struct Cut { std::string reason; bool expired; std::uint64_t count; };
Cut cuts[65];
std::uint64_t outerVisits=0, outerStop=0, probeVisits=0, probeStop=0;
bool stoppedOuter=false, stoppedProbe=false;
std::vector<std::uint64_t> rechecks;
void loadCuts() {
    std::istringstream trace(std::getenv("XQ_VISITS"));
    trace>>outerStop>>stoppedOuter;
    int depth;
    while(trace>>depth) {
        auto& c=cuts[depth];
        trace>>c.reason>>c.expired>>c.count;
    }
}
std::size_t distinct(std::vector<std::uint64_t>& hashes) {
    std::sort(hashes.begin(),hashes.end());
    hashes.erase(std::unique(hashes.begin(),hashes.end()),hashes.end());
    return hashes.size();
}
'''
VERIFY = r'''
    const auto& stage=cuts[challenger.depth];
    if(stage.reason=="skippedTime") return skip(Verification::time);
    if(stage.reason=="skippedBudget") return skip(Verification::budget);
    if(stage.reason.empty()) throw std::logic_error("unexpected comparison");
    probeVisits=0;
    probeStop=stage.count;
    stoppedProbe=stage.expired;
'''
END = r'''
    const auto real=boards.size()+rechecks.size();
    const auto primary=distinct(boards), isolated=distinct(rechecks);
    boards.insert(boards.end(),rechecks.begin(),rechecks.end());
    std::fprintf(stderr,"%zu %zu %zu %zu %llu\n",real,primary,isolated,distinct(boards),
                 static_cast<unsigned long long>(loopVisits));
'''


def instrument(file):
    src = file.read_text(encoding='utf8')
    anchor = '        if(*shared.deadline-start<=verificationMinTime)'
    begin = src.rindex('    if(shared.deadline) {', 0, src.index(anchor))
    src = src[:begin] + VERIFY + src[src.index('    ++row.verifyAttempts;', begin):]
    observer = loops.PROBE.replace('bool checked) {', 'bool checked, bool isolated) {').replace(
        'boards.push_back(p.hash);','(isolated?rechecks:boards).push_back(p.hash);')
    null = 'const int nullScore=-visit(childDepth,-beta,-beta+1,ply+1,quietPly+1,false);'
    call = '    auto result=searchSelected(root,options,moves,shared,learned?&options.weights:nullptr);'
    for old,new in [
        ('#include <thread>', '#include <thread>\n#include <cstdio>\n#include <sstream>'),
        ('using Clock=', PROBE + observer + 'using Clock='),
        ('++nodes;', '''++nodes;
        if(shared.isVerification) ++probeVisits; else ++outerVisits;
        ObserveVisit observed(ply,pos,checked,shared.isVerification);'''),
        (null, 'const auto saved=nullFloor; nullFloor=trail.size();\n            '+null+'\n            nullFloor=saved;'),
        ('(!shared.deadline || Clock::now()<*shared.deadline)',
         '(shared.isVerification?(!stoppedProbe || probeVisits<probeStop):(!stoppedOuter || outerVisits<outerStop))'),
        ('const bool timeout=cutoff && end>=*cutoff;', 'const bool timeout=stage.expired;'),
        (call, '    loadCuts();\n' + loops.BEGIN + call + END),
    ]:
        if src.count(old)!=1:
            raise ValueError(f'Instrumentation point changed near {old}')
        src = src.replace(old,new)
    file.write_text(src,encoding='utf8')


def build(work, jobs):
    project = work / 'engine'
    project.mkdir()
    source = ROOT / loops.ENGINE
    shutil.copyfile(source / 'CMakeLists.txt', project / 'CMakeLists.txt')
    for folder in ('src','cli','tests'):
        shutil.copytree(source / folder, project / folder)
    instrument(project / 'src/search.cpp')
    out = work / 'build'
    subprocess.run(['cmake','-S',project,'-B',out,'-G','Ninja','-DCMAKE_BUILD_TYPE=Release','-DBUILD_TESTING=OFF'],check=True)
    subprocess.run(['cmake','--build',out,'--target','chess-cpp','-j',str(jobs)],check=True)
    return out / ('chess-cpp.exe' if os.name=='nt' else 'chess-cpp')


def signature(result):
    outer = ('bestMove','score','completedDepth','proven','nodes','seldepth','pv')
    iteration = ('depth','completed','publishedDepth','bestMove','score','nodesDelta','pv')
    rv = ('nodes','status','previous','challenger','previousScore','challengerScore','previousDepth','challengerDepth')
    return [tuple(result[k] for k in outer),
            *[(tuple(r[k] for k in iteration), tuple(r['rootVerification'].get(k) for k in rv))
              for r in result['iterations']]]


def replay(exe, row, pair, arm, tail=4):
    original = pair[arm]
    iterations = original['iterations']
    checks = [r['rootVerification'] for r in iterations]
    remaining = original['nodes'] - sum(v['nodes'] for v in checks)
    # The engine polls every 128 visits and on root boundaries. Unwinding a
    # PVS re-search can record a few more visits after a timeout. Reconstruct
    # that poll and require an exact trace match, including the trailing visits.
    remaining = max(0, remaining-tail)
    cuts = [str(remaining), str(int(not iterations[-1]['completed']))]
    for i, v in enumerate(checks,1):
        count = max(0, v['nodes'] - tail) if v['timedOut'] else v['nodes']
        cuts.extend((str(i),v['status'],str(int(v['timedOut'])),str(count)))
    h = row['reversible']
    command = [exe,'search',row['board'],row['turn'],'32','1000','1','--no-root-graph','--no-exchange-probe',
               '--adaptive-verification',str(ARMS.index(arm)), '--diagnostics','lite',
               '--reversible',','.join((h['origin'],h['first'],''.join(h['moves']) or '-'))]
    env = {**os.environ, 'CHESS_CPP_STABLE_ROOT':'1', 'XQ_VISITS':' '.join(cuts)}
    run = subprocess.run(command, env=env, text=True, capture_output=True, check=True, timeout=120)
    data = json.loads(run.stdout)
    actual = signature({**data['result'],'iterations':data['iterations']})
    expected = signature(original)
    if actual!=expected:
        if tail:
            return replay(exe, row, pair, arm, tail-1)
        mismatch = next((i for i,(a,b) in enumerate(zip(actual,expected)) if a!=b), -1)
        print('exclude',row['id'],pair['rep'],arm,'mismatch',mismatch,flush=True)
        return None
    real, main, probes, unique, loops_seen = map(int, run.stderr.split())
    assert max(main,probes)<=unique<=min(main+probes,real) and real<=original['nodes']
    return dict(nonNull=real, main=main, verification=probes, distinct=unique, loops=loops_seen)


def run(exe, args):
    for dataset in ('checks','hold'):
        file = args.input / f'{dataset}-lite.json.gz'
        rows = {r['id']:r for r in positions(dataset)}
        def one(pair):
            result = {a:replay(exe, rows[pair['id']], pair, a) for a in ARMS}
            return dict(id=pair['id'], rep=pair['rep'], **result)
        output = dict(trace=bench.sha(file), pairs=[])
        with ThreadPoolExecutor(args.jobs) as pool:
            pairs = read(file)['pairs']
            for i, item in enumerate(pool.map(one,pairs),1):
                output['pairs'].append(item)
                if i%50==0 or i==len(pairs):
                    print(dataset,i,'/',len(pairs),flush=True)
                    dump(args.output/f'{dataset}-coverage.json.gz', output)


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('input',type=Path)
    cli.add_argument('output',type=Path)
    cli.add_argument('--jobs',type=int,default=2)
    args = cli.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        run(build(Path(folder),args.jobs),args)
