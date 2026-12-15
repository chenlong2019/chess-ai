"""Audit matched searches, candidate grading, trace coverage and paired games from compact archives."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from itertools import product
from pathlib import Path
from statistics import mean
import sys
from zipfile import ZipFile

from study import (ARMS, COUNTERS, HERE, LOOP_COUNTERS, PLAIN, RUNS, SPEED_LIMIT, TACTICAL_COUNTERS, TESTS,
                   TEACHER_SHA, bench, positions, read, switches)
from score import REFERENCE_LIMIT, common_line, matched_reviews, wanted
from scouts import PILOT, audit_pilot
sys.path.insert(0, str(HERE.parent / 'decision-time-2026-12-14'))
from verify import audit_iteration, interval, paired_probability
from nnue_short_positions import ARCHIVE_SHA, classes, coordinates, decode_pgn, game_key, history, replay_positions

ENGINE = '3d4304025e3dbef3a90b6081c2110b19ee17dd45481a5340bd1532027819a909'
BASE = '0421c9ceb5792a7d0ac71e30d7050442a9fc20eaaba54fa8ecb7b0a5d483f91d'
MATE = 998999 - 96 - 1000
LIMITS = {'grades': (2097152, 8388608), 'lines': (4194304, 16777216), 'free': (8388608,)}


def sources(archive, engine):
    """Optional offline check against the published CCPD zip, without rerunning any searches."""
    assert bench.sha(archive)==ARCHIVE_SHA
    rows = positions('hold') + positions('newgames')
    assert len({r['repoPath'] for r in rows})==len(rows)==792
    with ZipFile(archive) as raw:
        files = {k.partition('/')[2]:k for k in raw.namelist() if k.endswith('.pgn')}
        for row in rows:
            file = files[row['repoPath']]
            assert '/以賽事分類/'+row['group']+'/' in file
            data = raw.read(file)
            assert sha256(data).hexdigest()==row['sourceSha256']
            moves = coordinates(decode_pgn(data)[1],engine)
            key = game_key(moves)
            assert key==row['sourceId'] and moves[row['ply']] in row['legalMoves']
            roots,_ = replay_positions(moves,dict(id=key,group=row['group']))
            found = next(r for r in roots if r['id']==row['id'])
            assert all(row[k]==v for k,v in found.items())
    print('Verified PGN hashes, positions and histories',len(rows))


def samples():
    assert bench.sha(HERE/'positions.json.gz')=='41f759ba5bda5caa0e615af1b641624922d88b963af39704a54b2701ed788b66'
    hold, games = positions('hold'), positions('newgames')
    assert len(hold) == 432 and len(games) == 360
    assert len({p['sourceId'] for p in hold + games}) == 792
    seen = set()
    for pool in (hold, games):
        counts = Counter((p['group'], p['phase'], p['turn']) for p in pool)
        assert len(counts) == 18 and set(counts.values()) == {len(pool)//18}
        for p in pool:
            assert len(p['legalMoves']) >= 2 and p['quietPlies'] == len(p['reversible']['moves']) < 44
            assert max(history(p).values())==1
            ids = classes(p['board'], p['turn'], p['legalMoves'])
            assert seen.isdisjoint(ids)
            seen.update(ids)
    checks = positions('checks')
    first = {}
    for p in checks:
        first.setdefault(p['sourceId'],p)
    assert len(checks)==128 and len(first)==80 and [r['id'] for r in first.values()]==[r['id'] for r in positions('checkgames')]
    print('positions, games, checks and source games', len(hold), len(games), len(checks),
          len({p['sourceId'] for p in checks}))
    return {k:{p['id']:p for p in rows} for k,rows in [('hold',hold),('checks',checks),('newgames',games)]}


def audit_result(result, arm, ms):
    c, rows = result['counters'], result['iterations']
    assert set(c)==set(COUNTERS) and all(n>=0 for n in c.values())
    assert c['qNodes']+c['mainNodes']==result['nodes']==sum(i['nodesDelta'] for i in rows)
    assert c['closedCheckLoops']<=c['closedCheckLoopNodes']<=result['nodes']
    assert c['narrowedCheckLoops']<=c['closedCheckLoops'] and c['firstMoveCutoffs']<=c['cutoffs']
    for key, names in [('threatOrdering',('forcingCheckPriorities','materialThreatPriorities')),
                       ('cycleSearch',('narrowedCheckLoops','ignoredLoopHints','deferredLoopChecks')),
                       ('tacticalVerification',('counterReplyProtections','postExchangeProtections'))]:
        if not switches(arm)[key]:
            assert not any(c[n] for n in names)
    if ms:
        audit_iteration(result,False)
    for j,i in enumerate(rows):
        v = i['rootVerification']
        assert i['depth']==j+1 and v['nodes']<=i['nodesDelta'] and not v.get('extended') and not v['parallel']
        if v.get('tactical'):
            assert switches(arm)['tacticalVerification'] and v['attempts']==1 and 0<=v['mainLead']<25 and j>=3
            assert rows[j-1]['bestMove']==v['previous']!=v['challenger']
        if v['completed']:
            assert i['publishedDepth']==j+1 and not v['timedOut']
            assert i['bestMove']==v['previous' if v['previousScore']>=v['challengerScore'] else 'challenger']
            assert i['score']==max(v['previousScore'],v['challengerScore'])
        if v['status'] in ('skippedTime','skippedBudget','partial','timeout','aborted'):
            assert j>0 and all(i[k]==rows[j-1][k] for k in ('publishedDepth','bestMove','pv','score'))
    assert rows[-1]['publishedDepth']==result['completedDepth'] and result['pv'][0]==result['bestMove']
    assert all(result[k]==rows[-1][k] for k in ('score','bestMove','pv'))


def searches(data, name, rows, engine):
    ds, mode, threads, depth, nodes, ms, reps, arms = RUNS[name]
    assert data['engine']==engine and data['test']==name and tuple(data['arms'])==arms
    assert (data['dataset'], data['mode'], data['threads'], data['depth'], data['nodes'],
            data['timeMs'], data['rounds']) == (ds,mode,threads,depth,nodes,ms,reps)
    pairs = data['pairs']
    assert Counter((p['id'],p['rep']) for p in pairs)==Counter(product(rows,range(reps)))
    order = defaultdict(set)
    for p in pairs:
        key = p['id']
        assert p['first'] in arms
        actual = tuple(a for a in p if a in arms)
        assert set(actual)==set(arms) and p['first']==actual[0]
        order[key].add((p['rep'],actual,p['mask']))
        for a in arms:
            r = p[a]
            assert 0 < r['completedDepth']<=depth and r['nodes']>0 and (not nodes or r['nodes']<=nodes)
            if ds in ('hold','pauses'):
                assert r['bestMove'] in rows[key]['legalMoves']
            if key=='check-127':
                assert r['bestMove']=='5150'
            if mode=='lite':
                audit_result(r,a,ms)
    if reps==2:
        for v in order.values():
            first,second = sorted(v)
            assert first[2]==second[2] and first[1]==second[1][::-1]
    print('\n',name,len(pairs),'paired decisions')
    for a in arms:
        results = [p[a] for p in pairs]
        changed = Counter(p['id'] for p in pairs if p['standard']['bestMove']!=p[a]['bestMove'])
        times = sorted(r['elapsedMs'] for r in results)
        choices = defaultdict(set)
        for p in pairs:
            choices[p['id']].add(p[a]['bestMove'])
        print(a, 'ms / p95 / max, total and mean nodes, adopted depth, changed and self-unstable',
              round(mean(times),3),times[int(.95*len(times))],times[-1],sum(r['nodes'] for r in results),
              round(mean(r['nodes'] for r in results)), round(mean(r['completedDepth'] for r in results),4),
              sum(changed.values()),dict(Counter(changed.values())),sum(len(v)>1 for v in choices.values()))
        if ds in ('checks','pauses'):
            print('  resumed previous check',sum(p[a]['bestMove']==rows[p['id']]['old'] for p in pairs))
        if mode=='off':
            continue
        c = Counter()
        for r in results:
            c.update(r['counters'])
        it = [i for r in results for i in r['iterations']]
        vr = [i['rootVerification'] for i in it if i['rootVerification']['attempts']]
        tactical = [v for v in vr if v.get('tactical')]
        print('  first cutoff %, mean cutoff rank, LMR/PVS retries', round(100*c['firstMoveCutoffs']/c['cutoffs'],4),
              round(c['cutoffRankSum']/c['cutoffs'],4),c['lmrResearch'],c['pvsResearch'])
        print('  loops, visits, unit windows, deferrals, ignored hints',*(c[k] for k in LOOP_COUNTERS))
        print('  check and material priorities, reply and exchange protections',*(c[k] for k in TACTICAL_COUNTERS))
        print('  comparisons (completed), tactical (completed), held back, average verification ms',
              len(vr),sum(v['completed'] for v in vr),len(tactical),sum(v['completed'] for v in tactical),
              sum(any(i['completed'] and i['depth']>r['completedDepth'] for i in r['iterations']) for r in results),
              round(sum(v['elapsedUs'] for v in vr)/len(results)/1000,3))


def parity(directory, data, engine):
    path = directory/'parity.json.gz'
    if not path.exists() and directory.resolve()!=HERE:
        print('Separate reproduction without a historical binary')
        return
    old = read(path)
    assert old['engine']==engine and (directory.resolve()!=HERE or old['baseline']==BASE)
    fields = ('bestMove','score','nodes','completedDepth','seldepth','proven','pv')
    expected = {(n,p['id']):[p['standard'][k] for k in fields] for n in ('checks-depth','checks-nodes','hold-depth')
                for p in data[n]['pairs']}
    assert len(old['rows'])==len(expected)==688
    for name,key,*signature in old['rows']:
        assert signature==expected.pop((name,key))
    assert not expected
    print('Exact matches with previous executable',len(old['rows']))


def scores(directory, name, rows, engine):
    local = name=='lines'
    report = read(directory/(name+'.json.gz'))
    assert report['engine']==(engine if local else TEACHER_SHA)
    tasks = {(k,'free') for k in rows} if name=='free' else set(wanted(directory,'checks' if local else 'hold'))
    assert set(report['scores'])=={str(n) for n in LIMITS[name]}
    for budget, table in report['scores'].items():
        assert {(k,m) for k,vals in table.items() for m in vals}==tasks
        status = Counter()
        for k,choices in table.items():
            for m,s in choices.items():
                if s.get('unusable'):
                    assert not local
                    status[s['unusable']] += 1
                    continue
                assert s['pv'][0]==s['move'] and (m=='free' or m==s['move'])
                assert 0<s['nodes']<=int(budget) and s['depth']>0
                if not local:
                    assert s['move'] in rows[k]['legalMoves'] and s['unit'] in ('cp','mate')
                status[unit(s)] += 1
        print(name,budget,len(tasks),dict(status))
    return report['scores']


def bounds(directory, rows, engine):
    report = read(directory/'bounds.json.gz')
    assert report['engine']==engine and report['flags']==PLAIN and report['depth']==7
    assert set(report['tests'])=={'0','1'}
    for pvs,cases in report['tests'].items():
        assert cases.keys()==rows.keys()
        for pair in cases.values():
            assert pair['narrowed']['iterations']==pair['wide']['iterations']
            assert len(pair['wide']['iterations'])==7
            assert not pair['wide']['counters']['narrowedCheckLoops']
            assert not pair['wide']['counters']['deferredLoopChecks']
        for arm in ('wide','narrowed'):
            totals = Counter()
            for pair in cases.values():
                totals.update(pair[arm]['counters'])
            print('Isolated checks, PVS',pvs,arm,'nodes',sum(p[arm]['nodes'] for p in cases.values()),dict(totals))


def speed(directory, rows, engine, data):
    path = directory/'speed.json.gz'
    if not path.exists() and directory.resolve()!=HERE:
        return
    report = read(path)
    assert report['engine']==engine and (directory.resolve()!=HERE or report['baseline']==BASE)
    assert report['limit']==SPEED_LIMIT and len(report['pairs'])==1120
    for dataset in ('hold','checks'):
        pairs = [p for p in report['pairs'] if p['dataset']==dataset]
        diagnostics = {p['id']:p['standard'] for p in data[dataset+'-nodes']['pairs']}
        assert Counter((p['id'],p['rep']) for p in pairs)==Counter(product(rows[dataset],range(2)))
        by_id = defaultdict(list)
        for p in pairs:
            assert p['first']==next(iter(p['ms'])) and set(p['ms'])=={'baseline','standard'}
            assert min(p['ms'].values())>=0 and 0<p['result']['nodes']<=SPEED_LIMIT
            target = diagnostics[p['id']]
            assert all(target[k]==p['result'][k] for k in ('bestMove','score','nodes','completedDepth','proven'))
            by_id[p['id']].append(p)
        changes = []
        for k in sorted(by_id):
            a,b = by_id[k]
            assert a['first']!=b['first'] and a['mask']==b['mask'] and a['result']==b['result']
            changes.append(mean(p['ms']['standard']-p['ms']['baseline'] for p in (a,b)))
        total = {a:sum(p['ms'][a] for p in pairs) for a in ('baseline','standard')}
        print('Default speed, old and new ms',dataset,len(pairs),total,
              'change %',round(100*(total['standard']/total['baseline']-1),3),
              'ms / search',round(mean(changes),3),interval(changes))


def unit(s):
    if 'score' in s:
        return 'mate' if abs(s['score'])>=MATE else 'ordinary'
    return s.get('unusable') or s['unit']


def direction(v):
    return 'better' if v>0 else 'worse' if v<0 else 'equal'


def grades(data, arm, table, rows, budget, ci):
    local = data['dataset']=='checks'
    key = 'score' if local else 'value'
    by_id, excluded, outcomes, changes, groups = defaultdict(list), set(), Counter(), [], defaultdict(Counter)
    for p in data['pairs']:
        k = p['id']
        a, b = p['standard']['bestMove'], p[arm]['bestMove']
        if a==b:
            by_id[k].append(0)
            continue
        x,y = table[k][a],table[k][b]
        if all(unit(s) in ('ordinary','cp') for s in (x,y)):
            delta = y[key]-x[key]
            by_id[k].append(delta)
            changes.append((delta,k[:10],a,b))
            label = direction(delta)
        else:
            excluded.add(k)
            label = unit(x)+'/'+unit(y)
        outcomes[label] += 1
        if local:
            old = rows[k]['old']
            groups['return' if b==old else 'leave' if a==old else 'other'][label] += 1
    values = {k:mean(v) for k,v in sorted(by_id.items()) if k not in excluded}
    assert set(values)|excluded==set(rows) and all(len(by_id[k])==data['rounds'] for k in values)
    print('  grade',arm,budget,dict(outcomes),'positions, mean, CI',len(values),round(mean(values.values()),4),
          interval(list(values.values())) if ci and not local else '-')
    if ci and local:
        # Some games contribute many pause positions, usually with related
        # continuations. Each source with eligible positions gets one vote.
        sources = defaultdict(list)
        for k,change in values.items():
            sources[rows[k]['sourceId']].append(change)
        per_source = [mean(sources[k]) for k in sorted(sources)]
        print('  eligible games, mean, CI',len(per_source),round(mean(per_source),4),interval(per_source))
    if groups:
        print('  previous checking move', {k:dict(v) for k,v in groups.items()})
    if ci and changes:
        print('  extremes',min(changes),max(changes),'omitted',sorted(k[:10] for k in excluded))
    return values


def paired_changes(pairs, metric, rows=None):
    # Average the two order-reversed trials before resampling. Cluster the
    # repeated-check examples by their source game, which may supply many rows.
    diffs = defaultdict(list)
    for p in pairs:
        key = rows[p['id']]['sourceId'] if rows else p['id']
        diffs[key].append(metric(p['quality'])-metric(p['standard']))
    values = [mean(diffs[k]) for k in sorted(diffs)]
    return len(values),round(mean(values),4),interval(values)


def loop_visits(record, rows):
    pairs = record['pairs']
    def loops(r):
        return r['counters']['closedCheckLoopNodes']
    for label,metric in [('loops',loops),('elsewhere',lambda r:r['nodes']-loops(r))]:
        print('Check subtree',label,'sums',*[sum(metric(p[a]) for p in pairs) for a in ARMS],
              'position delta',paired_changes(pairs,metric),'source delta',paired_changes(pairs,metric,rows))


def check_references(directory, data, rows, engine):
    report = read(directory/'checks-reference.json.gz')
    assert report['engine']==engine and report['limit']==REFERENCE_LIMIT
    assert report['cases'].keys()==rows.keys()
    agreed = {}
    for k,record in report['cases'].items():
        assert set(record)==set(ARMS)
        for r in record.values():
            assert 0<r['completedDepth']<=32 and 0<r['nodes']<=REFERENCE_LIMIT
            assert r['pv'][0]==r['bestMove']
        line = common_line(record)
        if line:
            agreed[k] = line[:10]
    print('Checks with shared deep first move / different first move',len(agreed),len(rows)-len(agreed))
    for a in ARMS:
        results = [v[a] for v in report['cases'].values()]
        print('  deep',a,'depth, nodes, proven',round(mean(r['completedDepth'] for r in results),4),
              sum(r['nodes'] for r in results),sum(r['proven'] for r in results))
    for name,record in data.items():
        if record['dataset']!='checks':
            continue
        pairs = [p for p in record['pairs'] if p['id'] in agreed]
        print('  matches shared move',name,len(pairs),
              {a:sum(p[a]['bestMove']==agreed[p['id']][0] for p in pairs) for a in record['arms']})
    return agreed


def coverage(directory, data, rows, lines):
    name = data['dataset']
    path = directory/(name+'-coverage.json.gz')
    report = read(path)
    assert report['trace']==bench.sha(directory/(name+'-lite.json.gz'))
    source = 'free.json.gz' if name=='hold' else 'checks-reference.json.gz'
    assert report['reference']==bench.sha(directory/source)
    pairs = report['pairs']
    for original,p in zip(data['pairs'],pairs,strict=True):
        assert (original['id'],original['rep'])==(p['id'],p['rep'])
        line = lines.get(p['id'],[])
        for a in ARMS:
            r = p[a]
            assert max(r['main'],r['verification'])<=r['distinct']<=r['main']+r['verification']
            assert r['distinct']<=r['nonNull']<=original[a]['nodes']
            assert 0<=r['distinct']-r['outside']<=r['ownCycle']+r['opponentCycle']<=r['nonNull']-r['outside']
            seen = r['firstSeen']
            longest = max(r['mainPrefix'],r['privatePrefix'])
            assert len(seen)==10 and 0<=longest<=len(line)
            assert all(x<y for x,y in zip([0]+seen[:longest],seen[:longest]))
            assert not any(seen[longest:]) and max(seen)<=original[a]['nodes']
            assert bool(r['firstRank'])==bool(longest)
            if line and name=='hold':
                assert 1<=r['firstRank']<=len(rows[p['id']]['legalMoves'])
            elif line:
                assert r['firstRank']>=1
    print('\nCoverage',name,len(pairs))
    for a in ARMS:
        metrics = ('nonNull','main','verification','distinct','outside','ownCycle','opponentCycle')
        print(a,'sums', {f:sum(p[a][f] for p in pairs) for f in metrics})
        print(a,'means',{f:round(mean(p[a][f] for p in pairs),2) for f in metrics})
    for f in ('distinct','outside'):
        print(f, 'change per position', paired_changes(pairs,lambda r:r[f]))
        if name=='checks':
            print(f, 'equal weight per source game', paired_changes(pairs,lambda r:r[f],rows))
    valid = [p for p in pairs if p['standard']['firstRank']]
    assert len(valid)==len(lines)*data['rounds']
    if name=='hold':
        by_id = defaultdict(list)
        for p in valid:
            by_id[p['id']].append(p['standard']['firstRank']-p['quality']['firstRank'])
        print('Change in rank by position',Counter(direction(mean(v)) for v in by_id.values()))
    for label,metric in [('rank',lambda r:r['firstRank']),('top 5',lambda r:int(r['firstRank']<=5)),
                         ('first visit',lambda r:r['firstSeen'][0])]:
        print(label, len(valid), *(round(mean(metric(p[a]) for p in valid),5) for a in ARMS),
              paired_changes(valid,metric))
    for n in (1,2,4,6,8,10):
        eligible = [p for p in valid if len(lines[p['id']])>=n]
        if not eligible:
            continue
        def reached(r):
            return int(bool(r['firstSeen'][n-1]))
        print('reference prefix',n,'possible pairs',len(eligible),'either/main/comparison-only counts',
              *[(sum(reached(p[a]) for p in eligible),sum(p[a]['mainPrefix']>=n for p in eligible),
                 sum(p[a]['mainPrefix']<n<=p[a]['privatePrefix'] for p in eligible)) for a in ARMS],
              paired_changes(eligible,reached) if n>1 else '')


def agreement(data, free):
    pairs = [p for p in data['pairs'] if not free[p['id']]['free'].get('unusable')]
    print(data['test'],'agreement with teacher',len(pairs),
          {a:sum(p[a]['bestMove']==free[p['id']]['free']['move'] for p in pairs) for a in data['arms']})


def same_candidates(data, table):
    # Descriptive only. The two runs can disagree for reasons other than
    # verification. Restrict this count to checks of the two eventual moves.
    key = 'score' if data['dataset']=='checks' else 'value'
    delta = []
    for p in data['pairs']:
        a,b = (p[arm]['bestMove'] for arm in ARMS)
        if a==b:
            continue
        reviews = [i['rootVerification'] for i in p['quality']['iterations']]
        if not any(v.get('tactical') and v['completed'] and {v['previous'],v['challenger']}=={a,b} for v in reviews):
            continue
        old,new = table[p['id']][a],table[p['id']][b]
        if all(unit(s) in ('cp','ordinary') for s in (old,new)):
            delta.append(new[key]-old[key])
    print('Completed tactical comparison of both played moves',len(delta),dict(Counter(map(direction,delta))))


def tactical(data,table):
    counts,changes = Counter(),Counter()
    for p in data['pairs']:
        for x,y in matched_reviews(p):
            a,b = x['rootVerification'],y['rootVerification']
            assert x['depth']==y['depth'] and 0<=a['mainLead']<25
            counts['matched'] += 1
            counts['oldNodes'] += a['nodes']
            counts['protectedNodes'] += b['nodes']
            counts['differentScore'] += any(a[f]!=b[f] for f in ('previousScore','challengerScore'))
            if x['bestMove']==y['bestMove']:
                continue
            counts['changed'] += 1
            counts['sameFinal'] += p['standard']['bestMove']==p['tacticalVerification']['bestMove']
            left,right = (table[p['id']][r['bestMove']] for r in (x,y))
            if all(unit(s) in ('cp','ordinary') for s in (left,right)):
                key = 'score' if 'score' in left else 'value'
                changes[direction(right[key]-left[key])] += 1
            else:
                changes[unit(left)+'/'+unit(right)] += 1
    print('Isolated tactical reviews through first divergence',dict(counts),'changed grades',dict(changes))


def alternatives(archive, searches, rows, engine, cached):
    assert archive['engine']==engine and archive['selectionLimit']==4194304
    cases = archive['cases']
    assert len(cases)==59 and cases.keys()<=rows.keys()
    categories = defaultdict(list)
    for k,case in sorted(cases.items()):
        old,other = case['repeat'],case['alternative']
        assert old in rows[k]['reversible']['moves'][-8:-2:2]
        assert other['bestMove']!=old and 0<other['nodes']<=archive['selectionLimit']
        assert other['completedDepth']>0 and other['pv'][0]==other['bestMove']
        assert set(case['scores'])=={str(n) for n in LIMITS['lines']}
        diff = []
        for n in LIMITS['lines']:
            pair = case['scores'][str(n)]
            assert set(pair)=={old,other['bestMove']}
            for m,s in pair.items():
                assert s['move']==m==s['pv'][0] and s['depth']>0 and 0<s['nodes']<=n
                assert cached[str(n)].get(k,{}).get(m,s)==s
            if all(unit(s)=='ordinary' for s in pair.values()):
                diff.append(pair[other['bestMove']]['score']-pair[old]['score'])
        # The 50-point band is descriptive, in classical engine units. Never
        # turn a mate into an ordinary score or count it as a material swing.
        if len(diff)<2: label = 'mate involved'
        elif min(diff)>=50: label = 'alternative +50'
        elif max(diff)<=-50: label = 'repeat +50'
        else: label = 'small or unstable'
        categories[label].append(k)
    print('\nSeparate recheck of available checks',len(cases),'sources',len({rows[k]['sourceId'] for k in cases}))
    for label,ids in sorted(categories.items()):
        print(' ',label,len(ids),ids)
        for name in ('checks-off','checks-dual','checks-separate'):
            record = searches[name]
            counts = Counter()
            for p in record['pairs']:
                if p['id'] not in ids:
                    continue
                old = cases[p['id']]['repeat']
                for arm in record['arms']:
                    counts[arm] += p[arm]['bestMove']==old
            print('  ',name,'repeats out of',len(ids)*record['rounds'],dict(counts))


def restart_windows(directory):
    """Additional development run using the exact window also at the initial check."""
    other = read(directory/'pilot/restart.json.gz')['tests']
    assert set(other)=={'checks-depth','checks-nodes'}
    for name,reference in other.items():
        source = directory/(name+'.json.gz')
        assert bench.sha(source)==reference['source']
        before = {p['id']:p['quality'] for p in read(source)['pairs']}
        assert reference['cases'].keys()==before.keys()
        outcomes = defaultdict(Counter)
        for k,candidate in reference['cases'].items():
            first,second = before[k]['bestMove'],candidate['bestMove']
            assert candidate['pv'][0]==second and candidate['completedDepth']>0
            assert ('grading' in candidate)==(first!=second)
            if first==second:
                continue
            assert set(candidate['grading'])=={str(n) for n in LIMITS['lines']}
            for n,pair in candidate['grading'].items():
                assert set(pair)=={first,second}
                for move,line in pair.items():
                    assert line['move']==line['pv'][0]==move and 0<line['nodes']<=int(n)
                label = ('mate' if any(unit(v)=='mate' for v in pair.values()) else
                         direction(pair[second]['score']-pair[first]['score']))
                outcomes[n][label] += 1
        print('Initial check pilot',name,'nodes, grade',sum(v['nodes'] for v in reference['cases'].values()),dict(outcomes))


def matches(archive, starts, engine, arms=ARMS):
    assert archive['engine']==engine and archive['maxPlies']==1024
    assert archive['search']==dict(depth=32,timeMs=1000,threads=1,persistent=True,recordPv=True)
    assert archive['players']=={k:dict(name=a,weights=None,search=switches(a)) for k,a in zip(('a','b'),arms)}
    scores = defaultdict(dict)
    by_color, endings, elapsed = defaultdict(Counter), Counter(), defaultdict(list)
    counts, forced = Counter(), 0
    games = archive['games']
    for game in games:
        key,red = game['openingId'],game['red']
        assert key in starts and starts[key]['sourceId']==game['group']
        assert red in ('a','b') and red not in scores[key]
        result = {'1-0':1,'0-1':0,'1/2-1/2':.5,'*':None}[game['result']]
        if red=='a' and result is not None:
            result = 1-result
        scores[key][red] = result
        outcome = {1:'W',0:'L',.5:'D',None:'unfinished'}[result]
        counts[outcome] += 1
        by_color['red' if red=='b' else 'black'][outcome] += 1
        endings[game['reason']] += 1
        for i, (code,ms,n,d) in enumerate(zip(*(game[f] for f in ('moves','ms','nodes','depths')),strict=True)):
            if ms is None:
                assert n is None and d is None
                forced += 1
                continue
            assert ms>=0 and n>=0 and d>=0 and len(code)==4
            active_red = (starts[key]['turn']=='red')==(i%2==0)
            elapsed[1 if (red=='b')==active_red else 0].append(ms)
    assert set(scores)==set(starts) and all(set(p)=={'a','b'} for p in scores.values())
    values = {k:mean(v.values()) for k,v in scores.items() if None not in v.values()}
    units = list(values.values())
    print('\nGames',len(games),dict(counts),dict(by_color),dict(endings))
    print('Pairs, half-scores, points, rate, 95% interval, two-sided p',len(units),sorted(Counter(units).items()),
          2*sum(units),round(mean(units),6),interval(units),round(paired_probability(units),6))
    print('Plies',sum(len(g['moves']) for g in games),'forced',forced,
          'timed decisions',{arms[i]:(len(v),round(mean(v),3)) for i,v in elapsed.items()})
    if len(starts)==80:
        return
    for phase in ('opening','middlegame','endgame'):
        subset = [v for k,v in values.items() if starts[k]['phase']==phase]
        print(phase,len(subset),round(mean(subset),5) if subset else None)


def audit(directory, searches_only=False):
    if directory.resolve()==HERE:
        audit_pilot()
        restart_windows(directory)
    rows = samples()
    data = {name:read(directory/(name+'.json.gz')) for name in TESTS}
    engine = data['hold-off']['engine']
    if directory.resolve()==HERE:
        assert engine==ENGINE
    parity(directory,data,engine)
    bounds(directory,rows['checks'],engine)
    speed(directory,rows,engine,data)
    free = scores(directory,'free',rows['hold'],engine)['8388608']
    for ds,name in [('hold','grades'),('checks','lines')]:
        tables = scores(directory,name,rows[ds],engine)
        for test,record in data.items():
            if TESTS[test][0]!=ds:
                continue
            searches(record,test,rows[ds],engine)
            if 'tacticalVerification' in record['arms'] and record['mode']=='lite':
                tactical(record,tables[str(LIMITS[name][-1])])
            for arm in record['arms'][1:]:
                for limit,table in tables.items():
                    ci = record['timeMs'] and (arm=='quality' or limit==str(LIMITS[name][-1]))
                    grades(record,arm,table,rows[ds],limit,ci)
            if ds=='hold':
                agreement(record,free)
        same_candidates(data[ds+'-lite'],tables[str(LIMITS[name][-1])])
        lines = ({k:v['free']['pv'][:10] for k,v in free.items() if not v['free'].get('unusable')}
                 if ds=='hold' else check_references(directory,data,rows[ds],engine))
        coverage(directory,data[ds+'-lite'],rows[ds],lines)
        if ds=='checks':
            loop_visits(data['checks-lite'],rows['checks'])
            alternatives(read(directory/'alternatives.json.gz'),data,rows[ds],engine,tables)
    if searches_only:
        return
    if directory.resolve()==HERE:
        # The stage ended by request before all games finished. Keep both
        # singletons for replay, but never include them in the paired score.
        path = directory/'stage.json.gz'
        assert bench.sha(path)=='0100eff58c22a2933393c67a30b7197039b1f57220bed4dc71e1ab08339536eb'
        stage = read(path)
        assert stage['planned']==720 and len(stage['games'])==432 and len(stage['unpaired'])==2
        keys = {g['openingId'] for g in stage['games']}
        extra = {g['openingId'] for g in stage['unpaired']}
        assert len(keys)==216 and len(extra)==2 and extra.isdisjoint(keys) and extra<=rows['newgames'].keys()
        print('Partial stage, completed pairs only. Excluded single games',len(extra))
        matches(stage,{k:rows['newgames'][k] for k in keys},engine)
    for file,starts in [('games',rows['newgames']),('checkgames',{r['id']:r for r in positions('checkgames')})]:
        if directory.resolve()==HERE:
            print('Separate earlier pilot, excluded from the final comparison')
            matches(read(directory/'pilot'/(file+'.json.gz')),starts,PILOT)
        else:
            matches(read(directory/(file+'.json.gz')),starts,engine)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',nargs='?',type=Path,default=HERE)
    parser.add_argument('--source',type=Path,help='Verify the original CCPD zip instead of auditing search results')
    parser.add_argument('--engine',type=Path,help='Rules engine for resolving ambiguous PGN notation')
    parser.add_argument('--searches-only',action='store_true',help='Audit searches and grading while games are running')
    args = parser.parse_args()
    if args.source:
        if not args.engine:
            parser.error('--source requires --engine')
        sources(args.source,args.engine)
    else:
        audit(args.directory,args.searches_only)
