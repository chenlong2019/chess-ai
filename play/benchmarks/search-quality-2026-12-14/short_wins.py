"""Audit recorded short wins. Optionally re-enumerate all first moves and replay the two published modes."""
import argparse
from pathlib import Path
from statistics import mean
import subprocess

from audit import ENGINE, MATE
from study import HERE, bench, flags, read, switches

LIMIT = 131072


def measure(engine, row, arm):
    bench.SWITCHES[arm] = flags(arm)
    data = bench.search(engine,row,depth=32,nodes=LIMIT,mode='deep',arm=arm)
    cfg,r = data['config'],data['result']
    assert all(cfg[k]==v for k,v in switches(arm).items())
    assert not cfg['rootGraph'] and not cfg['exchangeProbe'] and not cfg['reversiblePlies']
    assert r['nodes']<=LIMIT and r['workers']==1 and r['bestMove']==r['pv'][0]
    roots = [m for m in data['workers'][0]['roots'] if m['depth']==1]
    assert [m['rank'] for m in roots]==list(range(1,len(roots)+1))
    assert len(roots)==row['legalCount'] or r['score']==998998
    assert sum(m['nodes'] for m in roots)==data['iterations'][0]['nodes']
    return dict(move=r['bestMove'],score=r['score'],proven=r['proven'],depth=r['completedDepth'],nodes=r['nodes'],
                depthOne={m['move']:m['nodes'] for m in roots})


def metrics(row,record):
    nodes = 0
    for rank,(m,n) in enumerate(record['depthOne'].items(),1):
        if m in row['wins']:
            return rank,nodes+1
        nodes += n
    raise ValueError(('no winning root move visited',row['id']))


def check_wins(oracle,rows):
    source = ''.join(f"{r['id']} {int(r['turn']=='black')} {r['board']}\n" for r in rows)
    result = subprocess.check_output([oracle],text=True,input=source)
    for row,line in zip(rows,result.splitlines(),strict=True):
        key,n,*wins = line.split()
        assert key==row['id'] and int(n)==row['legalCount']
        assert {s[:4]:int(s[5:]) for s in wins}==row['wins']
    print('Verified all winning first moves within seven plies',len(rows))


def audit(oracle,engine):
    path = HERE/'short-wins.json.gz'
    assert bench.sha(path)=='2ab4054dd64ad84a8c1b725f6c92e0b6e5501f6634b8a1582655f7074a8f4412'
    data = read(path)
    rows = data['rows']
    assert len(rows)==len({r['id'] for r in rows})==40
    assert data['engine']==ENGINE and data['limit']==LIMIT
    assert all(not r['quietPlies'] and not r['reversible']['moves'] and r['legalCount']>1 for r in rows)
    if oracle:
        check_wins(oracle,rows)
    for arm,results in data['arms'].items():
        ranks,visits = [],[]
        wins = mates = 0
        for row in rows:
            record = results[row['id']]
            rank,node = metrics(row,record)
            ranks.append(rank)
            visits.append(node)
            assert 0<node<=record['nodes']<=LIMIT and record['move'] in record['depthOne']
            wins += record['move'] in row['wins']
            mates += record['score']>=MATE
            if engine and arm!='quality2':
                replay = measure(engine,row,arm)
                assert replay==record and list(replay['depthOne'])==list(record['depthOne'])
        print(arm,'wins',wins,'mate scores',mates,'mean rank',mean(ranks),'top five',sum(i<=5 for i in ranks),
              'mean first node',mean(visits),'total nodes',sum(r['nodes'] for r in results.values()))


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--oracle',type=Path,help='Compiled short_wins.cpp')
    parser.add_argument('--engine',type=Path,help='Recheck standard and quality searches')
    args = parser.parse_args()
    audit(args.oracle,args.engine)
