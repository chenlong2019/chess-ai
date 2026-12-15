"""Replay measured visit limits offline. Count unique diagrams and exact reference-line prefixes."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import importlib.util
import json
import os
import subprocess
import tempfile

from study import ARMS, TEACHER_SHA, bench, dump, flags, positions, previous, read
from score import REFERENCE_LIMIT, common_line

spec = importlib.util.spec_from_file_location('visit_limits', previous.HERE / 'coverage.py')
trace = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trace)

# These observations do not change move order, move values or limits. Match the
# ancestor chain too, so reaching a diagram by a transposition is not enough.
REFERENCE = r'''
std::vector<std::uint64_t> reference, firstMoves, outsideCycles;
bool prefix[100]={true};
std::uint64_t pathHash[100]={}, cycleNodes[3]={};
bool underCheck[100]={};
int cycle[100]={};
int longestMain=0, longestPrivate=0;
std::uint64_t visits=0, firstSeen[10]={};
void referenceLine(Position p) {
    pathHash[0]=p.hash;
    underCheck[0]=p.check(p.turn);
    const auto* line=std::getenv("XQ_REFERENCE");
    if(!line) return;
    std::istringstream input(line);
    std::string code;
    while(input>>code) {
        if(code.size()!=4 || reference.size()>=10) throw std::logic_error("invalid reference");
        Move m{code[0]-'0'+9*(code[1]-'0'),code[2]-'0'+9*(code[3]-'0')};
        if(!p.isLegal(m)) throw std::logic_error("illegal reference");
        p.make(m);
        reference.push_back(p.hash);
    }
}
'''
VISIT = r'''
        ++visits;
        if(!isolated && ply==1 && !firstSeen[0] &&
           std::find(firstMoves.begin(),firstMoves.end(),p.hash)==firstMoves.end()) firstMoves.push_back(p.hash);
        if(!nullFloor) {
            pathHash[ply]=p.hash;
            underCheck[ply]=checked;
            cycle[ply]=cycle[ply-1];
            // Independent of the engine's history. Only count cycles entirely
            // inside this search. Index by ply even on a same-ply qsearch retry.
            if(!cycle[ply] && ply>=4 && !checked && underCheck[ply-1] && !underCheck[ply-2] &&
               underCheck[ply-3] && !underCheck[ply-4] && p.hash==pathHash[ply-4]) cycle[ply]=1+(ply%2);
            ++cycleNodes[cycle[ply]];
            if(!cycle[ply]) outsideCycles.push_back(p.hash);
        }
        if(!nullFloor && ply>=1 && ply<=int(reference.size())) {
            prefix[ply]=prefix[ply-1] && reference[ply-1]==p.hash;
            int& longest=isolated?longestPrivate:longestMain;
            if(prefix[ply]) {
                longest=std::max(longest,ply);
                if(!firstSeen[ply-1]) firstSeen[ply-1]=visits;
            }
        }
'''


def instrument(work, jobs):
    anchor = '        const auto n = trail.size();'
    assert trace.loops.PROBE.count(anchor)==1
    trace.loops.PROBE = REFERENCE + trace.loops.PROBE.replace(anchor, anchor+VISIT)
    trace.loops.BEGIN = '    referenceLine(root);\n' + trace.loops.BEGIN
    trace.END += r'''
    std::fprintf(stderr,"%zu %llu %llu\n",distinct(outsideCycles),
        static_cast<unsigned long long>(cycleNodes[1]),static_cast<unsigned long long>(cycleNodes[2]));
    std::fprintf(stderr,"%d %d %zu %llu\n",longestMain,longestPrivate,firstMoves.size(),
        static_cast<unsigned long long>(visits));
    for(auto v:firstSeen) std::fprintf(stderr,"%llu ",static_cast<unsigned long long>(v));'''
    return trace.build(work,jobs)


def replay(exe,row,pair,arm,line):
    result = pair[arm]
    iterations = result['iterations']
    checks = [i['rootVerification'] for i in iterations]
    main = result['nodes'] - sum(v['nodes'] for v in checks)
    history = row['reversible']
    suffix = ','.join((history['origin'],history['first'],''.join(history['moves']) or '-'))
    command = [exe,'search',row['board'],row['turn'],'32','1000','1','--no-root-graph','--no-exchange-probe',
               *flags(arm),'--diagnostics','lite','--reversible',suffix]
    # The periodic poll can precede the final counter by a few visits during
    # unwinding. Only accept a visit boundary reproducing the complete trace.
    # Recover the preceding 128-node poll even when more than four nested
    # re-searches entered during unwinding. A root-boundary stop has no tail.
    # Probe and main visits have independent budgets and independent tails.
    probe = next((v for v in reversed(checks) if v['timedOut']),None)
    probe_main = (probe['nodes'] if probe else 0)
    tails = [(n,n) for n in (4,3,2,1,0)] + [(main%128,probe_main%128),(main%128,0),(0,probe_main%128)]
    tails += [(n,4) for n in range(5,17)] + [(4,n) for n in range(5,17)]
    tried = set()
    for extra,probe_extra in tails:
        cuts = [str(max(0,main-extra)), str(int(not iterations[-1]['completed']))]
        for i,rv in enumerate(checks,1):
            count = max(0,rv['nodes']-probe_extra) if rv['timedOut'] else rv['nodes']
            cuts.extend((str(i),rv['status'],str(int(rv['timedOut'])),str(count)))
        if tuple(cuts) in tried:
            continue
        tried.add(tuple(cuts))
        env = {**os.environ, 'CHESS_CPP_STABLE_ROOT':'1','XQ_VISITS':' '.join(cuts),'XQ_REFERENCE':' '.join(line)}
        proc = subprocess.run(command,env=env,text=True,capture_output=True,check=True,timeout=240)
        data = json.loads(proc.stdout)
        actual = dict(**data['result'],iterations=data['iterations'])
        if trace.signature(actual)!=trace.signature(result):
            continue
        if [i['rootVerification'].get('tactical') for i in data['iterations']]!=[v.get('tactical') for v in checks]:
            continue
        if not all(data['counters'][k]==v for k,v in result['counters'].items()):
            continue
        real,primary,probes,distinct,_,outside,own,other,a,b,rank,visits,*seen = map(int,proc.stderr.split())
        assert visits==result['nodes'] and len(seen)==10
        assert max(primary,probes)<=distinct<=min(primary+probes,real)<=result['nodes']
        assert outside<=distinct and 0<=distinct-outside<=own+other<=real-outside
        assert 0<=max(a,b)<=len(line)
        assert sum(bool(n) for n in seen)==max(a,b)
        return dict(nonNull=real,main=primary,verification=probes,distinct=distinct,
                    outside=outside,ownCycle=own,opponentCycle=other,
                    mainPrefix=a,privatePrefix=b,firstRank=rank if seen[0] else None,firstSeen=seen)
    raise ValueError(('inexact replay',row['id'],pair['rep'],arm))


def measure(exe, directory, ds, jobs, resume=False):
    source = directory / (ds+'-lite.json.gz')
    rows = {r['id']:r for r in positions(ds)}
    result = dict(trace=bench.sha(source), pairs=[])
    references = {}
    if ds=='hold':
        path = directory / 'free.json.gz'
        result['reference'] = bench.sha(path)
        free = read(path)
        assert free['engine']==TEACHER_SHA and set(free['scores']['8388608'])==set(rows)
        for k,values in free['scores']['8388608'].items():
            if 'unusable' not in values['free']:
                references[k] = values['free']['pv'][:10]
    else:
        path = directory / 'checks-reference.json.gz'
        result['reference'] = bench.sha(path)
        deep = read(path)
        assert deep['engine']==read(source)['engine'] and deep['limit']==REFERENCE_LIMIT
        assert set(deep['cases'])==set(rows)
        references = {k:common_line(v)[:10] for k,v in deep['cases'].items()}
    def one(pair):
        row = rows[pair['id']]
        line = references.get(pair['id'],[])
        return dict(id=row['id'],rep=pair['rep'],**{a:replay(exe,row,pair,a,line) for a in ARMS})
    pairs = read(source)['pairs']
    target = directory/(ds+'-coverage.json.gz')
    if resume and target.exists():
        saved = read(target)
        assert saved['trace']==result['trace'] and saved.get('reference')==result.get('reference')
        assert len(saved['pairs'])<=len(pairs)
        for i,p in enumerate(saved['pairs']):
            assert (p['id'],p['rep'])==(pairs[i]['id'],pairs[i]['rep'])
            assert all('outside' in p[arm] and 'firstSeen' in p[arm] for arm in ARMS)
        result['pairs'] = saved['pairs']
    start = len(result['pairs'])
    with ThreadPoolExecutor(jobs) as pool:
        for i,entry in enumerate(pool.map(one,pairs[start:]),start+1):
            result['pairs'].append(entry)
            if i%50==0 or i==len(pairs):
                print(ds,i,'/',len(pairs),flush=True)
                tmp = target.with_name(ds+'-coverage.tmp.json.gz')
                dump(tmp,result)
                tmp.replace(target)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--jobs',type=int,default=2)
    parser.add_argument('--dataset',choices=['checks','hold'])
    parser.add_argument('--resume',action='store_true',help='Continue a partial trace of the same searches and reference')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        engine = instrument(Path(folder),args.jobs)
        for ds in ([args.dataset] if args.dataset else ('checks','hold')):
            measure(engine,args.directory,ds,args.jobs,args.resume)
