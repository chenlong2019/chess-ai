"""Check the isolated cycle switch on decisions sampled without looking at the next move."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from hashlib import sha256
import json
from pathlib import Path
from statistics import mean
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from study import HERE, PAUSE_ARMS, bench, dump, positions, read
from score import local
from audit import ENGINE, LIMITS, direction, history, interval, matches, searches, unit
from nnue_short_positions import ARCHIVE_SHA, START, canonical, coordinates, decode_pgn, game_key

SAMPLE = HERE/'pause-positions.json.gz'
BUDGETS = LIMITS['lines']


def excluded(development):
    return set(development) | {r['sourceId'] for ds in ('hold','newgames') for r in positions(ds)}


def extract(archive, engine, development, path):
    assert bench.sha(archive)==ARCHIVE_SHA
    seen = excluded(development)
    stats = Counter()
    with ZipFile(archive) as z, path.open('w',encoding='utf8') as stream:
        for name in z.namelist():
            if '/大師對局/' not in name or not name.endswith('.pgn'):
                continue
            stats['files'] += 1
            raw = z.read(name)
            try:
                codes = coordinates(decode_pgn(raw)[1],engine)
            except (ValueError,KeyError,IndexError,UnicodeError):
                stats['invalid'] += 1
                continue
            src = game_key(codes)
            if src in seen:
                stats['skip'] += 1
                continue
            seen.add(src)
            stats['parsed'] += 1
            body = dict(id=src,file=name.partition('/')[2],sha=sha256(raw).hexdigest(),start=START,codes=codes)
            print(json.dumps(body,ensure_ascii=False,separators=(',',':')),file=stream)
    return dict(stats)


def select(stream, stats, development):
    cmd = ['node','--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',HERE/'replay.mjs',stream,'select-pauses']
    rows = [json.loads(line) for line in subprocess.check_output(cmd).splitlines()]
    stats['qualifying'] = len(rows)
    # Pick at most one root per diagram up to mirroring and rotation with
    # colors exchanged. Break ties and cap the sample before seeing any score.
    seen = {canonical(r['board'],r['turn']) for ds in ('hold','newgames','checks') for r in positions(ds)}
    selected = []
    for r in sorted(rows,key=lambda x:sha256(('pause-v1-'+x['id']).encode()).digest()):
        key = canonical(r['board'],r['turn'])
        if key in seen:
            continue
        seen.add(key)
        selected.append(r)
    stats['distinct'] = len(selected)
    return dict(archive=ARCHIVE_SHA,stats=stats,development=sorted(development),rows=selected[:360])


def verify_sample(archive,engine):
    expected = read(SAMPLE)
    with TemporaryDirectory() as folder:
        path = Path(folder)/'games.jsonl'
        development = expected['development']
        stats = extract(archive,engine,development,path)
        assert select(path,stats,development)==expected
    print('Verified sample from source archive',len(expected['rows']),expected['stats'])


def candidates(data):
    moves = defaultdict(set)
    for p in data['pairs']:
        moves[p['id']].update(p[a]['bestMove'] for a in PAUSE_ARMS)
    return moves


def grade(directory,engine,jobs):
    source = directory/'pauses.json.gz'
    target = directory/'pause-grades.json.gz'
    data = read(source)
    assert data['engine']==bench.sha(engine) and data['test']=='pauses'
    meta = dict(engine=data['engine'],sample=bench.sha(SAMPLE),search=bench.sha(source))
    result = read(target) if target.exists() else dict(**meta,cases={})
    assert all(result[k]==v for k,v in meta.items())
    cases = result['cases']
    chosen = candidates(data)

    def one(row):
        old = row['old']
        # Always evaluate the old check, one independently chosen alternative,
        # and every move actually selected. No selection by score or agreement.
        other = bench.search(engine,row,depth=32,nodes=BUDGETS[0],mode='lite',bans=[old])['result']
        alternative = {k:other[k] for k in ('bestMove','pv','nodes','completedDepth','proven','score')}
        assert other['bestMove'] in row['legalMoves'] and other['bestMove']!=old
        moves = sorted(chosen[row['id']]|{old,other['bestMove']})
        scores = {str(n):{m:local(engine,row,n,m) for m in moves} for n in BUDGETS}
        return dict(alternative=alternative,scores=scores)

    with ThreadPoolExecutor(jobs) as pool:
        work = {pool.submit(one,r):r['id'] for r in positions('pauses') if r['id'] not in cases}
        for task in as_completed(work):
            cases[work[task]] = task.result()
            assert bench.sha(engine)==meta['engine']
            tmp = directory/'pause-grades.tmp.json.gz'
            dump(tmp,result)
            tmp.replace(target)
            print('Graded',len(cases),'/',len(chosen),flush=True)


def audit(directory, searches_only, sample_only=False):
    assert bench.sha(SAMPLE)=='a4c98ea7e8ab2c8fd21871a762afb0fae07a4d4fbe4f4d06f062b2a41bf3ccb3'
    sample = read(SAMPLE)
    rows = {r['id']:r for r in sample['rows']}
    assert sample['archive']==ARCHIVE_SHA and len(sample['development'])==432
    assert len(rows)==len(sample['rows'])==min(360,sample['stats']['distinct'])
    assert len({r['sourceId'] for r in rows.values()})==len(rows)
    assert len({canonical(r['board'],r['turn']) for r in rows.values()})==len(rows)
    assert excluded(sample['development']).isdisjoint(r['sourceId'] for r in rows.values())
    for r in rows.values():
        history(r)
        assert r['old'] in r['legalMoves'] and len(r['legalMoves'])>1
        assert 8<=r['quietPlies']<56 and r['reversible']['moves'][-6]==r['old']
    print('Sample',sample['stats'],len(rows),Counter((r['phase'],r['turn']) for r in rows.values()))
    if sample_only:
        return
    data = read(directory/'pauses.json.gz')
    engine = data['engine']
    if directory.resolve()==HERE:
        assert engine==ENGINE
    searches(data,'pauses',rows,engine)
    chosen = candidates(data)
    report = read(directory/'pause-grades.json.gz')
    assert report['sample']==bench.sha(SAMPLE) and report['search']==bench.sha(directory/'pauses.json.gz')
    assert report['engine']==engine and report['cases'].keys()==rows.keys()
    groups = defaultdict(set)
    for key,rec in report['cases'].items():
        alt = rec['alternative']
        old,other = rows[key]['old'],alt['bestMove']
        assert old!=other==alt['pv'][0] and 0<alt['nodes']<=BUDGETS[0] and alt['completedDepth']>0
        assert set(rec['scores'])==set(map(str,BUDGETS))
        diffs = []
        for n in BUDGETS:
            table = rec['scores'][str(n)]
            assert set(table)==chosen[key]|{old,other}
            for move,line in table.items():
                assert move in rows[key]['legalMoves'] and move==line['pv'][0]==line['move']
                assert 0<line['nodes']<=n and line['depth']>0
            if all(unit(table[m])=='ordinary' for m in (old,other)):
                diffs.append(table[other]['score']-table[old]['score'])
        if len(diffs)<2: label = 'mate involved'
        elif min(diffs)>=50: label = 'alternative +50'
        elif max(diffs)<=-50: label = 'repeat +50'
        else: label = 'small or unstable'
        groups[label].add(key)
    pairs = data['pairs']
    # Count decisions on each kind of check independently of whether the two
    # configurations happened to disagree. Keep both trials from a root paired.
    for label,ids in sorted(groups.items()):
        results = [p for p in pairs if p['id'] in ids]
        by_id = defaultdict(list)
        for p in results:
            first,second = (p[a]['bestMove']==rows[p['id']]['old'] for a in PAUSE_ARMS)
            by_id[p['id']].append(int(second)-int(first))
        changes = [mean(by_id[k]) for k in sorted(ids)]
        print(label,len(ids),'old checks out of',len(results),
              [sum(p[a]['bestMove']==rows[p['id']]['old'] for p in results) for a in PAUSE_ARMS],
              'shift',round(mean(changes),4),interval(changes))
    for label,metric in [('loop nodes',lambda r:r['counters']['closedCheckLoopNodes']),
                         ('other nodes',lambda r:r['nodes']-r['counters']['closedCheckLoopNodes']),
                         ('published depth',lambda r:r['completedDepth'])]:
        diffs = defaultdict(list)
        for p in pairs:
            diffs[p['id']].append(metric(p['cycleSearch'])-metric(p['standard']))
        values = [mean(diffs[k]) for k in sorted(diffs)]
        print(label,'average change and interval',round(mean(values),4),interval(values))
    for n in BUDGETS:
        deltas,excluded_keys,outcomes = defaultdict(list),set(),Counter()
        for p in pairs:
            k = p['id']
            a,b = [p[arm]['bestMove'] for arm in PAUSE_ARMS]
            table = report['cases'][k]['scores'][str(n)]
            if a==b:
                deltas[k].append(0)
            elif all(unit(table[m])=='ordinary' for m in (a,b)):
                delta = table[b]['score']-table[a]['score']
                deltas[k].append(delta)
                outcomes[direction(delta)] += 1
            else:
                outcomes[unit(table[a])+'/'+unit(table[b])] += 1
                excluded_keys.add(k)
        values = [mean(deltas[k]) for k in sorted(rows.keys()-excluded_keys)]
        print(n,'decision grades',dict(outcomes),'eligible, change and interval',len(values),round(mean(values),4),interval(values))
    if not searches_only:
        matches(read(directory/'pausegames.json.gz'),rows,engine,PAUSE_ARMS)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',nargs='?',type=Path,default=HERE)
    parser.add_argument('--engine',type=Path)
    parser.add_argument('--jobs',type=int,default=1)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--grade',action='store_true')
    mode.add_argument('--source',type=Path)
    mode.add_argument('--searches-only',action='store_true')
    args = parser.parse_args()
    if (args.grade or args.source) and not args.engine:
        parser.error('Regenerating the sample or grading moves requires --engine')
    if args.source:
        verify_sample(args.source,args.engine)
    elif args.grade:
        grade(args.directory,args.engine,args.jobs)
    else:
        audit(args.directory,args.searches_only,args.directory.resolve()==HERE and not args.searches_only)
