"""Ordering, completed checking cycles, and interrupted tactical comparisons."""
import json
import os
import subprocess
import sys

EXE, MODEL = sys.argv[1:]
ENV = {**os.environ, 'CHESS_CPP_STABLE_ROOT':'1', 'CHESS_CPP_SKIP_ROOT_GRAPH':'1'}
FLAGS = {'threatOrdering':'--threat-ordering', 'cycleSearch':'--cycle-search',
         'tacticalVerification':'--tactical-verification'}
ON = [v for f in FLAGS.values() for v in (f,'1')]
OFF = [v for f in FLAGS.values() for v in (f,'0')]
SIGNATURE = ('bestMove','score','completedDepth','nodes','proven','pv','seldepth')
# CCPD 1a79dd2b. The main comparison is within a quarter pawn at depth seven.
CLOSE = ('0080cba00/0009b0000/000da0900/e000e000e/007100e0d/020000700/700070000/060060200/000000000/003454300',
         'red', '0080cba00/0009b0000/000da0900/e000e0e0e/007100000/000000700/70007000d/062060000/000000000/003454320,red,7967868427156364')
# Black has checked three times and played a cannon move. The rook can restart.
PAUSE = ('000000000/000c00000/000000000/000000000/e00010000/007000000/700000000/000000000/00d800000/000050000',
         'black', '000000000/000c00000/000000000/000000000/e00000001/007000000/700000000/000800000/d00050000/000000000,black,37384849383949483938484908288444')
# CCPD c621d2f0. Keep the fallback and a cannon capture ahead of two
# single-reply checks and a rook attacking a cannon. No preceding history.
THREATS = ('00a0cb000/0000b0000/0000a0000/e000e006e/000000e00/700170000/000000907/000000800/0000000d0/000504300',
           'red', None)


def command(row, *flags, threads=1, depth=7, mode='lite'):
    board,turn,history = row
    args = ['search',board,turn,str(depth),'0',str(threads),'--fixed-depth','--no-exchange-probe',*flags]
    if history:
        args += ['--reversible',history]
    if mode:
        args += ['--diagnostics',mode]
    return args


def run(*args, **kwargs):
    return subprocess.check_output([EXE,*command(*args,**kwargs)], env=ENV, text=True, timeout=30)


def probe(*args, **kwargs):
    data = json.loads(run(*args,**kwargs))
    c,n = data['counters'],data['result']['nodes']
    assert n == c['mainNodes']+c['qNodes'] == sum(i['nodesDelta'] for i in data['iterations'])
    assert c['closedCheckLoopNodes'] <= n
    assert c['narrowedCheckLoops'] <= c['closedCheckLoops']
    for k in ('closedCheckLoopNodes','narrowedCheckLoops','ignoredLoopHints','deferredLoopChecks','postExchangeProtections'):
        assert c[k] == sum(w['counters'][k] for w in data['workers'])
    return data


def signature(report):
    return tuple(report['result'][k] for k in SIGNATURE)


for name,flag in FLAGS.items():
    invalid = subprocess.run([EXE,*command(CLOSE,flag,'2')],env=ENV,text=True,capture_output=True,timeout=10)
    assert invalid.returncode and flag+' expects 0 or 1' in invalid.stderr
    # A different mode's bounds and move hints cannot warm a new search.
    row = PAUSE if name=='cycleSearch' else CLOSE
    off = probe(row)
    assert not off['config'][name] and signature(off)==signature(probe(row,*OFF))
    requests = [command(row,flag,v) for v in ('1','0','0')]
    lines = ''.join('\t'.join([str(i),*cmd])+'\n' for i,cmd in enumerate(requests))
    replies = subprocess.check_output([EXE,'serve'],input=lines,env=ENV,text=True,timeout=30).splitlines()
    first,second,warm = map(json.loads,replies)
    assert first['config'][name] and not second['config'][name]
    # Modes share physical storage. Different evictions can change the node
    # count slightly, but the first compatible repeat should be much cheaper.
    assert all(second['result'][k]==off['result'][k] for k in ('bestMove','score','completedDepth','pv'))
    assert second['result']['nodes'] > off['result']['nodes']*0.75
    assert warm['result']['nodes'] < second['result']['nodes']/2

for row in (CLOSE,PAUSE):
    lite = probe(row,*ON)
    assert all(lite['config'][key] for key in FLAGS)
    assert signature(lite)==signature(probe(row,*ON,mode='deep'))
    words = run(row,*ON,mode=None).split()
    plain = dict(zip(words[::2],words[1::2]))
    for key,word in [('bestMove','bestmove'),('score','score'),('nodes','nodes'),('completedDepth','depth')]:
        assert str(lite['result'][key])==plain[word]

# Check the order actually searched, not just the number of detected threats.
def order_at_one(report):
    return [r['move'] for r in report['workers'][0]['roots'] if r['depth']==1]


before = order_at_one(probe(THREATS,depth=1,mode='deep'))
ranked = probe(THREATS,'--threat-ordering','1',depth=1,mode='deep')
after = order_at_one(ranked)
assert sorted(before)==sorted(after) and before[:2]==after[:2]==['7363','7303']
assert set(after[2:5])=={'7370','3538','3530'} and before.index('3530')>after.index('3530')
assert ranked['counters']['forcingCheckPriorities']==2 and ranked['counters']['materialThreatPriorities']==1

for threads in (1,2,4):
    c = probe(PAUSE,*ON,threads=threads)['counters']
    assert 0 < c['narrowedCheckLoops'] <= c['closedCheckLoops'] <= c['closedCheckLoopNodes']
    assert c['deferredLoopChecks']
    assert c['ignoredLoopHints'] and not c['forcingCheckPriorities'] and not c['materialThreatPriorities']
    assert probe(CLOSE,*ON,threads=threads)['counters']['materialThreatPriorities']

# Translating a bound never depends on reducing a legal evasion.
assert probe(PAUSE,*ON,'--lmr','0')['counters']['narrowedCheckLoops']
assert not probe(PAUSE,*ON,'--tt','0')['counters']['ignoredLoopHints']
# Isolate the window conversion from selective main-search pruning. The
# checking move can still win the comparison on every completed iteration.
plain_search = ['--lmr','0','--tt','0','--pvs','0','--nmp','0','--forward-pruning','0',
                '--singular-extension','0','--root-verification','0','--no-aspiration']
wide = probe(PAUSE,*plain_search,depth=6)
exact = probe(PAUSE,*plain_search,'--cycle-search','1',depth=6)
assert exact['counters']['deferredLoopChecks'] and exact['counters']['narrowedCheckLoops']
assert exact['result']['bestMove']=='3839'
assert [(i['bestMove'],i['score']) for i in wide['iterations']]==[(i['bestMove'],i['score']) for i in exact['iterations']]

for row,flags in [(PAUSE[:2]+(None,),[]), (PAUSE,['--root-heuristics','0']), (CLOSE,[])]:
    raw = probe(row,*flags)
    cycled = probe(row,*flags,'--cycle-search','1')
    assert signature(raw)==signature(cycled) and not cycled['counters']['narrowedCheckLoops']

full = probe(CLOSE,'--tactical-verification','1')
last = full['iterations'][-1]['rootVerification']
assert last['tactical'] and last['completed'] and 0<=last['mainLead']<25
assert last['previousDepth']==last['challengerDepth']==7
assert full['counters']['counterReplyProtections'] and full['counters']['postExchangeProtections']
# End the second private search one visit before it can finish. Neither its
# candidate nor the complete first candidate may replace the published PV.
limit = full['result']['nodes']-1
partial = probe(CLOSE,'--tactical-verification','1','--nodes',str(limit))
prior,stopped = partial['iterations'][-2:]
rv = stopped['rootVerification']
assert partial['result']['nodes']==limit and rv['status']=='partial' and rv['tactical']
assert rv['previousDepth']==7 and rv['challengerDepth']<7
assert all(prior[k]==stopped[k] for k in ('publishedDepth','bestMove','score','pv'))
for flags in (['--root-verification','0'],['--lmr','0'],['--nnue',MODEL]):
    a = probe(CLOSE,*flags,depth=5)
    b = probe(CLOSE,*flags,'--tactical-verification','1',depth=5)
    assert signature(a)==signature(b)
    assert not any(r['rootVerification'].get('tactical') for r in b['iterations'])
