"""Get an unrestricted reference line and compare differing moves under equal node limits."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
import subprocess

from study import ARMS, HERE, TESTS, TEACHER_SHA, bench, dump, flags, grade, positions, read, switches

REFERENCE_LIMIT = 16777216


def common_line(record):
    """Only a shared prefix can serve as a reference for both search modes."""
    line = []
    for a,b in zip(*(record[arm]['pv'] for arm in ARMS)):
        if a!=b:
            break
        line.append(a)
    return line


def references(args):
    # A repeated history can be adjudicated differently by an external engine.
    # Keep all moves eligible, run both policies cold and retain disagreements.
    engine = bench.sha(args.engine)
    out = args.directory/'checks-reference.json.gz'
    results = read(out) if out.exists() else dict(engine=engine,limit=REFERENCE_LIMIT,cases={})
    assert results['engine']==engine and results['limit']==REFERENCE_LIMIT
    cases = results['cases']
    for arm in ARMS:
        bench.SWITCHES[arm] = flags(arm)

    def search(row):
        record = {}
        for arm in ARMS:
            data = bench.search(args.engine,row,depth=32,nodes=REFERENCE_LIMIT,mode='lite',arm=arm)
            assert all(data['config'][k]==v for k,v in switches(arm).items())
            assert data['config']['reversiblePlies']==len(row['reversible']['moves'])
            r = data['result']
            assert 0<r['nodes']<=REFERENCE_LIMIT and r['bestMove']==r['pv'][0]
            record[arm] = {k:r[k] for k in ('bestMove','score','nodes','completedDepth','proven','pv')}
        return record

    rows = positions('checks')
    with ThreadPoolExecutor(args.jobs) as pool:
        work = {pool.submit(search,r):r['id'] for r in rows if r['id'] not in cases}
        for task in as_completed(work):
            cases[work[task]] = task.result()
            assert bench.sha(args.engine)==engine
            tmp = out.with_name('checks-reference.tmp.json.gz')
            dump(tmp,results)
            tmp.replace(out)
            print('reference',len(cases),'/',len(rows),flush=True)


def matched_reviews(pair):
    # Isolate the first divergence: both searches must have followed the
    # same choices and use the same depth, moves and main-search lead.
    left,right = (pair[a]['iterations'] for a in ('standard','tacticalVerification'))
    for x,y in zip(left,right):
        a,b = x['rootVerification'],y['rootVerification']
        if b.get('tactical') and a['completed'] and b['completed'] and all(
                a.get(k)==b.get(k) for k in ('previous','challenger','mainLead')):
            yield x,y
        if x['score']!=y['score'] or x['bestMove']!=y['bestMove']:
            break


def wanted(directory, dataset):
    needed = defaultdict(set)
    for name, (ds, *_) in TESTS.items():
        if ds != dataset:
            continue
        data = read(directory / (name+'.json.gz'))
        assert data['test'] == name
        for pair in data['pairs']:
            choices = {pair[a]['bestMove'] for a in data['arms']}
            if len(choices)>1:
                needed[pair['id']].update(choices)
            if data['mode']=='lite' and 'tacticalVerification' in data['arms']:
                for x,y in matched_reviews(pair):
                    if x['bestMove']!=y['bestMove']:
                        needed[pair['id']].update((x['bestMove'],y['bestMove']))
    if dataset=='checks':
        # Include the preselected survival, alternative check and tactical cases
        # even when all searches agree. Keep repetition adjudication in-project.
        for key, moves in {'127':['5150'],'130':['6353','7170'],'460':['3839','3130','3832'],
                           '464':['3839','3836'],'521':['4046','4857','4729']}.items():
            needed['check-'+key].update(moves)
    return [(key, move) for key in sorted(needed) for move in sorted(needed[key])]


def local(engine, row, limit, move):
    legal = subprocess.check_output([engine,'legal',row['board'],row['turn']],text=True).split()
    assert move in legal
    r = bench.search(engine,row,depth=32,nodes=limit,mode='lite',bans=sorted(set(legal)-{move}))['result']
    assert r['bestMove']==move and r['nodes']<=limit and r['pv'][0]==move
    return dict(move=move,score=r['score'],depth=r['completedDepth'],nodes=r['nodes'],proven=r['proven'],pv=r['pv'])


def alternatives(args):
    # Choose one alternative before comparing it with the old check. Only the
    # repeated move is excluded here. A different check is a valid alternative.
    cmd = ['node','--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',HERE/'replay.mjs',args.directory,'available-checks']
    repeats = json.loads(subprocess.check_output(cmd))
    rows = {r['id']:r for r in positions('checks')}
    engine = bench.sha(args.engine)
    selection_limit = 4194304
    out = args.directory / 'alternatives.json.gz'
    results = read(out) if out.exists() else dict(engine=engine,selectionLimit=selection_limit,cases={})
    assert results['engine']==engine and results['selectionLimit']==selection_limit
    done = results['cases']
    assert all(repeats[k]==s['repeat'] for k,s in done.items())
    cached = read(args.directory/'lines.json.gz')
    assert cached['engine']==engine

    def compare(k):
        row, check = rows[k], repeats[k]
        other = bench.search(args.engine,row,depth=32,nodes=selection_limit,mode='lite',bans=[check])['result']
        assert other['bestMove'] not in ('none',check)
        # Store no wall-clock data in the fixed-node selection record.
        choice = {name:other[name] for name in ('bestMove','pv','nodes','completedDepth','proven','score')}
        scores = {}
        for number in (4194304,16777216):
            known = cached['scores'][str(number)].get(k,{})
            scores[str(number)] = {m:known.get(m) or local(args.engine,row,number,m) for m in (check,other['bestMove'])}
        return dict(repeat=check,alternative=choice,scores=scores)

    with ThreadPoolExecutor(args.jobs) as pool:
        work = {pool.submit(compare,k):k for k in repeats if k not in done}
        for task in as_completed(work):
            done[work[task]] = task.result()
            assert bench.sha(args.engine)==engine
            tmp = out.with_name('alternatives.tmp.json.gz')
            dump(tmp,results)
            tmp.replace(out)
            print('alternatives',len(done),'/',len(repeats),flush=True)


def measure(args):
    checks = args.task=='lines'
    engine = bench.sha(args.engine)
    if not checks:
        assert engine == TEACHER_SHA
    rows = {r['id']:r for r in positions('checks' if checks else 'hold')}
    tasks = ([(k,None) for k in rows] if args.task=='free' else
             wanted(args.directory,'checks' if checks else 'hold'))
    budgets = {'free':[8388608], 'grades':[2097152,8388608], 'lines':[4194304,16777216]}[args.task]
    out = args.directory / (args.task+'.json.gz')
    results = read(out) if out.exists() else dict(engine=engine, scores={})
    assert results['engine'] == engine
    for budget in budgets:
        scores = results['scores'].setdefault(str(budget),{})
        pending = [(k,m) for k,m in tasks if (m or 'free') not in scores.get(k,{})]
        print(args.task,budget,'remaining',len(pending),'total',len(tasks),flush=True)
        def evaluate(key,move):
            return (local if checks else grade)(args.engine,rows[key],budget,move)
        with ThreadPoolExecutor(args.jobs) as pool:
            work = {pool.submit(evaluate,k,m):(k,m) for k,m in pending}
            for n, future in enumerate(as_completed(work),1):
                k,m = work[future]
                scores.setdefault(k,{})[m or 'free'] = future.result()
                if n%20==0 or n==len(work):
                    assert bench.sha(args.engine)==engine
                    tmp = out.with_name(args.task+'.tmp.json.gz')
                    dump(tmp,results)
                    tmp.replace(out)
                    print(args.task,budget,n,'/',len(work),flush=True)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('task',choices=['free','grades','lines','alternatives','reference'])
    parser.add_argument('engine',type=Path)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--jobs',type=int,default=1)
    args = parser.parse_args()
    {'alternatives':alternatives,'reference':references}.get(args.task,measure)(args)
