"""Matched searches and color-reversed games for three independently selectable search changes."""
import argparse
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path
import os
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE.parent / 'decision-time-2026-12-14'))
import experiment as previous
from experiment import TEACHER_SHA, bench, dump, grade, read

FLAGS = {'threatOrdering':'--threat-ordering', 'cycleSearch':'--cycle-search',
         'tacticalVerification':'--tactical-verification'}
ARMS = ('standard', 'quality')
SPEED_LIMIT = 1048576
PLAIN = ['--lmr','0','--tt','0','--nmp','0','--forward-pruning','0','--singular-extension','0',
         '--root-verification','0','--no-aspiration']
ABLATIONS = ('standard', *FLAGS, 'quality')
# dataset, diagnostics, threads, depth, nodes, ms per search, repetitions, arms
TESTS = {
    'hold-off': ('hold', 'off', 1, 32, 0, 1000, 2, ARMS),
    'checks-off': ('checks', 'off', 1, 32, 0, 1000, 2, ARMS),
    'hold-lite': ('hold', 'lite', 1, 32, 0, 1000, 2, ARMS),
    'checks-lite': ('checks', 'lite', 1, 32, 0, 1000, 2, ARMS),
    'hold-dual': ('hold', 'off', 2, 32, 0, 1000, 2, ARMS),
    'checks-dual': ('checks', 'off', 2, 32, 0, 1000, 2, ARMS),
    'hold-depth': ('hold', 'lite', 1, 8, 0, 0, 1, ABLATIONS),
    'checks-depth': ('checks', 'lite', 1, 8, 0, 0, 1, ABLATIONS),
    'hold-nodes': ('hold', 'lite', 1, 32, 1048576, 0, 1, ABLATIONS),
    'checks-nodes': ('checks', 'lite', 1, 32, 1048576, 0, 1, ABLATIONS),
    'hold-separate': ('hold', 'off', 1, 32, 0, 1000, 2, ABLATIONS),
    'checks-separate': ('checks', 'off', 1, 32, 0, 1000, 2, ABLATIONS),
}
# This additional sample is selected from the preceding moves alone. Keep its
# two-arm study separate from both the original suite and candidate grading.
PAUSE_ARMS = ('standard','cycleSearch')
RUNS = {**TESTS, 'pauses':('pauses','lite',1,32,0,1000,2,PAUSE_ARMS)}
LOOP_COUNTERS = ['closedCheckLoops','closedCheckLoopNodes','narrowedCheckLoops','deferredLoopChecks','ignoredLoopHints']
TACTICAL_COUNTERS = ['forcingCheckPriorities','materialThreatPriorities','counterReplyProtections','postExchangeProtections']
COUNTERS = ['mainNodes','qNodes','cutoffs','firstMoveCutoffs','cutoffRankSum','lmrResearch','pvsResearch',
            *LOOP_COUNTERS,*TACTICAL_COUNTERS]


def positions(name):
    if name=='pauses':
        return read(HERE/'pause-positions.json.gz')['rows']
    if name == 'checks':
        return previous.positions(name)
    if name == 'checkgames':
        # As in the original loop study, take the first qualifying pause from
        # each source game. Phase labels are only for the arena's input schema.
        rows = []
        for row in positions('checks'):
            if row['id']!='check-'+row['sourceId']:
                continue
            major = sum(p in '12689d' for p in row['board'])
            rows.append(dict(row,phase='endgame' if major<6 else 'middlegame'))
        assert len(rows)==80
        return rows
    return read(HERE / 'positions.json.gz')[name]


def switches(arm):
    return {key:arm in (key,'quality') for key in FLAGS}


def flags(arm):
    return [word for k, v in switches(arm).items() if v for word in (FLAGS[k], '1')]


def run(engine, row, arm, test):
    _, mode, threads, depth, nodes, ms, _, _ = RUNS[test]
    bench.SWITCHES[arm] = flags(arm)
    data = bench.search(engine, row, depth=depth, nodes=nodes, ms=ms, threads=threads, arm=arm, mode=mode)
    if mode == 'off':
        return data
    cfg, c, r = data['config'], data['counters'], data['result']
    assert all(cfg[k] == v for k,v in switches(arm).items())
    assert cfg['evaluator'] == 'classical' and cfg['rootVerification'] and not cfg['adaptiveVerification']
    assert cfg['rootHeuristics'] and cfg['forwardPruning'] and cfg['singularExtension']
    assert not cfg['rootGraph'] and not cfg['exchangeProbe'] and cfg['reversiblePlies'] == len(row['reversible']['moves'])
    assert c['mainNodes'] + c['qNodes'] == r['nodes'] == sum(i['nodesDelta'] for i in data['iterations'])
    return dict(**r, iterations=data['iterations'], counters={k:c[k] for k in COUNTERS})


def worker(job):
    args, index, mask = job
    ds, _, _, _, _, _, rounds, arms = RUNS[args.test]
    bench.affinity(mask)
    rows, results = positions(ds), []
    for rep in range(rounds):
        for i in range(index, len(rows), args.jobs):
            row = rows[i]
            order = bench.rotate(arms, index + i // args.jobs)
            if rep:
                order.reverse()
            pair = dict(id=row['id'], rep=rep, mask=mask, first=order[0])
            for arm in order:
                pair[arm] = run(args.engine, row, arm, args.test)
            results.append(pair)
    return results


def search(args):
    masks = [int(m,0) for m in args.masks.split(',')] if args.masks else [0]*args.jobs
    assert len(masks) == args.jobs
    ds, mode, th, d, n, ms, reps, arms = RUNS[args.test]
    meta = dict(engine=bench.sha(args.engine), test=args.test, dataset=ds, machine=bench.hardware(), mode=mode,
                threads=th, depth=d, nodes=n, timeMs=ms, rounds=reps, arms=arms, jobs=args.jobs)
    print(meta, flush=True)
    with ProcessPoolExecutor(args.jobs) as pool:
        batches = pool.map(worker, [(args, i, mask) for i,mask in enumerate(masks)])
        pairs = [p for batch in batches for p in batch]
    assert bench.sha(args.engine) == meta['engine'] and len(pairs) == reps*len(positions(ds))
    dump(args.output / (args.test+'.json.gz'), dict(**meta,pairs=pairs))
    print(args.test, 'pairs', len(pairs), 'changed',
          sum(p['standard']['bestMove'] != p[arms[-1]]['bestMove'] for p in pairs), flush=True)


def parity(args):
    cases = []
    for test in ('hold-depth','checks-depth','checks-nodes'):
        rows = {r['id']:r for r in positions(TESTS[test][0])}
        data = read(args.output / (test+'.json.gz'))
        assert data['engine'] == bench.sha(args.engine)
        cases.extend((test,rows[p['id']],p['standard']) for p in data['pairs'])

    def check(task):
        test,row,r = task
        _,_,_,d,n,*_ = TESTS[test]
        old = bench.search(args.baseline,row,depth=d,nodes=n,mode='lite')['result']
        fields = ('bestMove','score','nodes','completedDepth','seldepth','proven','pv')
        assert all(old[k]==r[k] for k in fields), (test,row['id'],old)
        return [test,row['id'],*(old[k] for k in fields)]

    with ThreadPoolExecutor(args.jobs) as pool:
        rows = list(pool.map(check, cases))
    dump(args.output/'parity.json.gz', dict(baseline=bench.sha(args.baseline),engine=bench.sha(args.engine),rows=rows))
    print('baseline checks', len(rows))


def bounds(args):
    """Isolate the score conversion and ordering with other main-search heuristics disabled."""
    engine = bench.sha(args.engine)
    archive = dict(engine=engine,depth=7,flags=PLAIN,tests={})
    for pvs in ('0','1'):
        for arm in ('wide','narrowed'):
            bench.SWITCHES[arm] = PLAIN+['--pvs',pvs,'--cycle-search',str(int(arm=='narrowed'))]

        def one(row):
            result = {}
            for arm in ('wide','narrowed'):
                data = bench.search(args.engine,row,arm=arm,depth=7,mode='lite')
                cfg = data['config']
                assert cfg['cycleSearch']==(arm=='narrowed') and cfg['pvsEnabled']==(pvs=='1')
                assert not any(cfg[k] for k in ('lmrEnabled','ttEnabled','nmpEnabled','forwardPruning',
                                                'singularExtension','rootVerification','aspiration'))
                result[arm] = dict(nodes=data['result']['nodes'],
                                   iterations=[[i['bestMove'],i['score']] for i in data['iterations']],
                                   counters={k:data['counters'][k] for k in LOOP_COUNTERS})
            return row['id'],result

        with ThreadPoolExecutor(args.jobs) as pool:
            archive['tests'][pvs] = dict(pool.map(one,positions('checks')))
        print('PVS',pvs,'positions',len(archive['tests'][pvs]),flush=True)
    assert bench.sha(args.engine)==engine
    dump(args.output/'bounds.json.gz',archive)


def speed_worker(job):
    args, index, mask = job
    bench.affinity(mask)
    binaries = {'baseline':args.baseline, 'standard':args.engine}
    records = []
    for dataset in ('hold','checks'):
        rows = positions(dataset)
        for rep in range(2):
            for i in range(index,len(rows),args.jobs):
                row = rows[i]
                order = bench.rotate(tuple(binaries),index+i//args.jobs+rep)
                results = {a:bench.search(binaries[a],row,depth=32,nodes=SPEED_LIMIT) for a in order}
                elapsed = {a:r.pop('elapsedMs') for a,r in results.items()}
                assert results['baseline']==results['standard'],(dataset,row['id'],results)
                records.append(dict(dataset=dataset,id=row['id'],rep=rep,mask=mask,first=order[0],
                                    result=results['baseline'],ms=elapsed))
    return records


def speed(args):
    """Check whether the disabled features themselves slow down the default engine."""
    masks = [int(m,0) for m in args.masks.split(',')] if args.masks else [0]*args.jobs
    assert len(masks)==args.jobs
    meta = dict(baseline=bench.sha(args.baseline),engine=bench.sha(args.engine),machine=bench.hardware(),
                limit=SPEED_LIMIT,jobs=args.jobs)
    with ProcessPoolExecutor(args.jobs) as pool:
        batches = pool.map(speed_worker,[(args,i,mask) for i,mask in enumerate(masks)])
        pairs = [p for batch in batches for p in batch]
    assert bench.sha(args.baseline)==meta['baseline'] and bench.sha(args.engine)==meta['engine']
    dump(args.output/'speed.json.gz',dict(**meta,pairs=pairs))
    print('default speed pairs',len(pairs))


def play(args):
    pool,folder = {'play':('newgames',''), 'play-checks':('checkgames','special'),
                   'play-pauses':('pauses','pause')}[args.test]
    arms = PAUSE_ARMS if pool=='pauses' else ARMS
    players = {key:dict(name=arm, weights=None, search=switches(arm)) for key,arm in zip(('a','b'),arms)}
    pairs = []
    for i,row in enumerate(positions(pool),1):
        h = row['reversible']
        start = dict(id=row['id'], group=row['sourceId'],phase=row['phase'],
                     board=h['origin'],turn=h['first'],moves=h['moves'])
        pairs.append(dict(id=f'pair-{i}',opening=start))
    batch = args.output/folder
    batch.mkdir(parents=True,exist_ok=True)
    arena = batch / 'arena'
    plan = dict(version=3, engine=str(args.engine.resolve()), output=str(arena.resolve()), players=players,
                pairs=pairs, resume=True, maxPlies=1024, concurrency=args.jobs,
                search=dict(depth=32,timeMs=1000,threads=1,persistent=True,recordPv=True))
    path = batch / 'arena-plan.json'
    dump(path,plan)
    env = {**os.environ,'CHESS_CPP_STABLE_ROOT':'1','CHESS_CPP_SKIP_ROOT_GRAPH':'0'}
    subprocess.run(['node', ROOT/'scripts/learning/arena.mjs', '--plan',path],env=env,check=True)
    previous.archive(arena,args.engine)
    if folder:
        filename = 'checkgames.json.gz' if pool=='checkgames' else 'pausegames.json.gz'
        (batch/'games.json.gz').replace(args.output/filename)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('test',choices=[*RUNS,'parity','bounds','speed','play','play-checks','play-pauses'])
    parser.add_argument('engine',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--jobs',type=int,default=1)
    parser.add_argument('--masks',help='Logical CPU mask per search worker, comma separated')
    parser.add_argument('--baseline',type=Path,help='Original search executable for parity')
    args = parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    if args.test in ('parity','speed') and not args.baseline:
        parser.error(args.test+' requires --baseline')
    {'parity':parity,'bounds':bounds,'speed':speed,'play':play,'play-checks':play,'play-pauses':play}.get(args.test,search)(args)
