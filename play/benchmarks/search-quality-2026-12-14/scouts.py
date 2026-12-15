"""Reconstruct a discarded shallow-search experiment only in a temporary copy."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
import os
import shutil
import subprocess
import tempfile

from study import HERE, ROOT, bench, flags, positions, read

PILOT = '2508bb48195badaa4fadf3da171331755367c722696e4a1bac868adaa24322f7'
MATE = 998999 - 96 - 1000
FIELDS = 'root depth ply beta trial full used extra'.split()

# Only the abandoned pilot tried a full evasion one ply shallower first.
TRIAL = '''                const bool scout=shared.cycleSearch && useLmr && depth>=3 && beta-original==1 &&
                    moves.size()>1 && !shared.isVerification && alpha>-mateThreshold && beta<mateThreshold;
                const auto restored=[&](int remaining) {
                    return -checkLoop.score(visit(remaining,low,high,ply+1,quietPly+quiet,false,
                                                  forcedEscape?moveStack[1].to:-1));
                };
                score=restored(next-int(scout));
                if(scout) {
                    if constexpr(lite) ++counters.checkLoopScouts;
                    // Independent recheck goes here.
                    if((score<beta || !score || std::abs(score)>=mateThreshold) &&
                       !shared.stop.load(std::memory_order_relaxed)) {
                        if constexpr(lite) ++counters.checkLoopResearches;
                        score=restored(next);
                    }
                }
'''


# Each observed search is single-threaded. Keep the same table and eviction
# decisions as a real retry. Undo every write, latest first, before returning.
JOURNAL = r'''
struct SavedEntry { AtomicEntry* slot; Entry before; };
std::vector<SavedEntry> writes;
bool observing=false;
void restoreTable() {
    while(!writes.empty()) {
        const auto last=writes.back();
        writes.pop_back();
        last.slot->key.store(last.before.key);
        last.slot->ruleKey.store(last.before.ruleKey);
        last.slot->data.store(packEntry(last.before));
    }
    observing=false;
}
'''

# Clone the search state immediately after the shallow trial. Caches for static
# evaluations and legality don't influence scores, but copy them too. Scratch
# move lists are rebuilt by visit(). There is no wall clock or node cutoff for
# the independent continuation. Do not recursively audit the extra searches.
RECHECK = r'''
                    const bool measure=!observing && !shared.stop.load(std::memory_order_relaxed);
                    int full=0;
                    std::uint64_t extra=0;
                    if(measure) {
                        if(pairedTable || shared.deadline || shared.isVerification || nnue || weights)
                            throw std::logic_error("fixed single-worker classical search only");
                        observing=true;
                        Shared probe(shared.table);
                        probe.generation=shared.generation;
                        probe.modeKey=shared.modeKey;
                        probe.cycle=shared.cycle;
                        probe.cycleSearch=shared.cycleSearch;
                        probe.exchange=shared.exchange;
                        auto copy=std::make_unique<Context>(pos,probe,id,weights,nullptr);
                        COPY_STATE
                        full=-checkLoop.score(copy->visit(next,low,high,ply+1,quietPly+quiet,false,
                            forcedEscape?moveStack[1].to:-1));
                        extra=copy->nodes;
                        restoreTable();
                        const bool accepted=score>=beta && score && std::abs(score)<mateThreshold;
                        std::fprintf(stderr,"%s %d %d %d %d %d %d %llu\n",moveStack[0].code().c_str(),
                            depth,ply,beta,score,full,int(accepted),static_cast<unsigned long long>(extra));
                    }
'''


def instrument(folder, jobs):
    project = folder / 'engine'
    project.mkdir()
    engine = ROOT/'modules/xiangqi-engine'
    for name in ('src','cli','tests'):
        shutil.copytree(engine/name,project/name)
    shutil.copyfile(engine/'CMakeLists.txt',project/'CMakeLists.txt')
    header = project/'src/search_counters.hpp'
    counters = header.read_text(encoding='utf8')
    anchor = 'F(deferredLoopChecks)'
    assert counters.count(anchor)==1
    header.write_text(counters.replace(anchor,'F(checkLoopScouts) F(checkLoopResearches) '+anchor),encoding='utf8')
    file = project/'src/search.cpp'
    src = '#include <cstdio>\n' + file.read_text(encoding='utf8')
    start = src.index('                // Keep the full evasion depth.')
    stop = src.index('                if constexpr(lite) {',start)
    assert 'score=-checkLoop.score(raw);' in src[start:stop]
    src = src[:start]+TRIAL+src[stop:]
    fields = ('positions repetition killers killerScores history captureHistory continuationHistory moveStack '
              'rootReply protectedReply quietPliesAt pinChecksAt tableSalt forwardPruning allowSingularExtension '
              'usePvs useLmr useTt useNmp verifyingClassical threatOrdering tacticalPass insideCheckLoop tempoWeight').split()
    assignments = '\n'.join(f'copy->{k}={k};' for k in fields)
    edits = [
        ('class TranspositionTable {', JOURNAL+'class TranspositionTable {'),
        ('        return cluster.entries[target].write<observe>(entry);',
         '        if(observing) writes.push_back({&cluster.entries[target],cluster.entries[target].read()});\n'
         '        return cluster.entries[target].write<observe>(entry);'),
        ('                    // Independent recheck goes here.', RECHECK.replace('COPY_STATE',assignments)),
        ('                        score=restored(next);', r'''
                        const auto beforeRetry=nodes;
                        score=restored(next);
                        if(measure && !shared.stop.load(std::memory_order_relaxed) && (full!=score || nodes-beforeRetry!=extra))
                            throw std::logic_error("full retry mismatch");'''),
    ]
    for anchor,replacement in edits:
        assert src.count(anchor)==1,anchor
        src = src.replace(anchor,replacement)
    file.write_text(src,encoding='utf8')
    build = folder/'build'
    subprocess.run(['cmake','-S',project,'-B',build,'-G','Ninja','-DCMAKE_BUILD_TYPE=Release','-DBUILD_TESTING=OFF'],check=True)
    subprocess.run(['cmake','--build',build,'--target','chess-cpp','-j',str(jobs)],check=True)
    return build/('chess-cpp.exe' if os.name=='nt' else 'chess-cpp')


def measure(exe, directory, jobs):
    path = directory/'checks-nodes.json.gz'
    data = read(path)
    rows = {r['id']:r for r in positions('checks')}
    assert data['test']=='checks-nodes' and data['threads']==1 and data['nodes']==1048576
    def one(pair):
        row = rows[pair['id']]
        expected = pair['quality']
        h = row['reversible']
        history = ','.join((h['origin'],h['first'],''.join(h['moves']) or '-'))
        command = [exe,'search',row['board'],row['turn'],'32','0','1','--no-root-graph','--no-exchange-probe',
                   '--fixed-depth','--nodes',str(data['nodes']),'--reversible',history,*flags('quality'),'--diagnostics','lite']
        result = subprocess.run(command,env={**os.environ,'CHESS_CPP_STABLE_ROOT':'1'},text=True,
                                capture_output=True,timeout=240)
        if result.returncode:
            raise RuntimeError((row['id'],result.returncode,result.stderr[-500:]))
        record = json.loads(result.stdout)
        assert all(record['result'][k]==expected[k] for k in ('bestMove','completedDepth','score','nodes','proven','seldepth','pv'))
        assert all(record['counters'][k]==v for k,v in expected['counters'].items())
        for i,j in zip(record['iterations'],expected['iterations'],strict=True):
            assert all(i[k]==j[k] for k in ('depth','completed','publishedDepth','bestMove','score','nodesDelta','pv'))
        events = []
        for line in result.stderr.splitlines():
            root,*numbers = line.split()
            depth,ply,beta,trial,full,used,extra = map(int,numbers)
            events.append([root,depth,ply,beta,trial,full,used,extra])
        return row['id'],events
    with ThreadPoolExecutor(jobs) as pool:
        cases = dict(pool.map(one,data['pairs']))
    result = dict(source=bench.sha(path),fields=FIELDS,cases=cases)
    assert result==read(directory/'scouts.json.gz')
    print('Verified searches, completed trials',len(cases),sum(map(len,cases.values())))


def audit_pilot(directory=HERE/'pilot'):
    source = directory/'checks-nodes.json.gz'
    data, archive = read(source), read(directory/'scouts.json.gz')
    assert bench.sha(source)==archive['source'] and archive['fields']==FIELDS
    assert data['engine']==PILOT and data['test']=='checks-nodes' and data['nodes']==1048576
    table = {p['id']:p['quality'] for p in data['pairs']}
    assert len(table)==len(data['pairs'])==128 and table.keys()==archive['cases'].keys()
    rejected, lost, depth_counts = Counter(),Counter(),Counter()
    accepted = retries = recovered = on_leader = 0
    for key,events in archive['cases'].items():
        c = table[key]['counters']
        assert len(events)==c['checkLoopScouts'] and sum(1-r[6] for r in events)==c['checkLoopResearches']
        for root,depth,ply,beta,trial,full,used,extra in events:
            assert 3<=depth<=32 and ply>=1 and -MATE<beta<MATE and extra>0
            assert used==int(trial>=beta and trial!=0 and abs(trial)<MATE)
            if not used:
                retries += 1
                recovered += full>=beta
                continue
            accepted += 1
            if full<beta:
                rejected[key] += 1
                depth_counts[depth] += 1
                on_leader += root==table[key]['bestMove']
                if full<=-MATE:
                    lost[key] += 1
    print('Pilot accepted / retried / retried cutoffs',accepted,retries,recovered)
    print('Overturned / positions / under selected move / by depth',sum(rejected.values()),len(rejected),on_leader,depth_counts)
    print('Overturned with losing mate score',sum(lost.values()),lost)
    assert (accepted,retries,recovered)==(11919,2618,874)
    assert (sum(rejected.values()),len(rejected),on_leader,sum(lost.values()),len(lost))==(169,58,46,6,4)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path,nargs='?',default=HERE/'pilot')
    parser.add_argument('--recheck',action='store_true',help='Rebuild the pilot in a temporary directory and replay every trial')
    parser.add_argument('--jobs',type=int,default=2)
    args = parser.parse_args()
    audit_pilot(args.directory)
    if args.recheck:
        with tempfile.TemporaryDirectory() as folder:
            measure(instrument(Path(folder),args.jobs),args.directory,args.jobs)
