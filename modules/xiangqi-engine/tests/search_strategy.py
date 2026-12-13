"""Classical gameplay across real turns, including declined plans and captures."""
import json
import os
import subprocess
import sys

ENGINE = sys.argv[1]
ENV = {**os.environ, 'CHESS_CPP_STABLE_ROOT': '1'}


def request(board, turn, depth, line='', threads=2, detail='lite', extra=()):
    args = ['search', board, turn, str(depth), '0', str(threads), '--fixed-depth',
            '--no-root-graph', '--no-exchange-probe', *extra]
    for i in range(0, len(line), 4):
        args.extend(('--play', line[i:i+4]))
    if detail:
        args.extend(('--diagnostics', detail))
    return args


def serve(*args):
    commands = ''.join('\t'.join([str(i), *a]) + '\n' for i, a in enumerate(args))
    lines = subprocess.check_output([ENGINE, 'serve'], text=True, input=commands,
                                    timeout=30, env=ENV).splitlines()
    assert len(lines) == len(args)
    return [json.loads(line) if line.startswith('{') else line for line in lines]


# CCPD 8c13d57. Keep six black turns warm. Promoting the prior continuation
# in the shallow paired order used to replace 4344 with a forced loss (-M11).
origin = '00a0c0000/000000006/002ba7000/000000000/700000080/000000000/000000090/000d30010/000050000/000400000'
history = '47693733484974713948334349397181777681616987'
commands = [request(origin, 'red', 5, history[:n]) for n in range(4, len(history)+1, 8)]
for repeat in range(2):
    reports = serve(*commands)
    assert reports[-2]['result']['pv'][:3] == ['8161', '6987', '6164']
    assert reports[-1]['strategy']['previousPv'] == '6164'
    assert reports[-1]['result']['bestMove'] == '4344'

# Two captures clear the suffix. The two previous hashes still establish a
# real link. A stronger new line must prevail even after the expected reply.
origin = '000bc0a00/0000b0000/0900a000d/00007000e/e00000000/000070000/788021007/009600003/000040000/001054000'
first = request(origin, 'black', 7, '1224')
second = request(origin, 'black', 7, '122443426042')
a, b = serve(first, second)
assert a['result']['pv'][:3] == ['4342', '6042', '5676']
assert b['config']['reversiblePlies'] == 0 and b['strategy']['previousPv'] == '5676'
assert b['result']['bestMove'] == '4544' and '5654' in b['strategy']['atRisk']
assert b['iterations'][-1]['rootVerification']['status'] == 'completed'
# At the first dynamic layer the current leader stays first. The old plan
# and the threatened rook move are distinct, legal siblings, in that order.
for threads in (1, 2):
    deep = request(origin, 'black', 8, '122443426042', threads=threads, detail='deep')
    search = serve(first, deep)[1]
    assert search['strategy']['pvPriority']
    ranks = {r['rank']: r['move'] for w in search['workers'] for r in w['roots']
             if r['depth'] == 8 and r['attempt'] == 1}
    assert (ranks[1], ranks[2]) == ('4544', '5676')
    if threads == 2:
        assert ranks[3] == '5654'

# Production (without diagnostics) must also retain a legal published line.
raw, reused = serve(first[:-2], second)
assert raw.startswith('bestmove 4342 ') and reused['strategy']['previousPv'] == '5676'
for flags in (['--ban', '5676'], ['--carry-pv', '0'], ['--nmp', '0']):
    rejected = serve(first, second+flags)[1]
    assert rejected['strategy']['previousPv'] == 'none'
for flags in ((), ('--history', '1', '--history', '2')):
    same = request(b['position']['board'], 'red', 7, extra=flags)
    rejected = serve(first, same)[1]
    assert not rejected['strategy']['linked'] and rejected['strategy']['previousPv'] == 'none'

# A carried pawn plan competes with a retained rook incursion. The early
# paired comparisons are unchanged, with no promotion on a fail-low.
origin = '000bc0008/0008b0000/a070a0900/0000e000e/e00000e00/000000010/700070707/000030600/000040000/100054300'
first = request(origin, 'red', 7, '06053136')
second = request(origin, 'red', 7, '0605313605043646')
a, b = serve(first, second)
s = b['strategy']
assert a['result']['pv'][:3] == ['0504', '3646', '6665']
assert s['linked'] and s['previousPv'] == '6665' and '7572' in s['retained']
assert not s['pvPriority'] and s['focus'] == 'none'
assert b['result']['bestMove'] == '6665'
assert b['iterations'][-1]['rootVerification']['status'] == 'none'
# Deep siblings can be promoted, with no change to the incumbent or set.
deep = request(origin, 'red', 8, '0605313605043646', detail='deep')
deeper = serve(first, deep)[1]
roots = [x for w in deeper['workers'] for x in w['roots'] if x['depth']==8 and x['attempt']==1]
order = [r['move'] for r in sorted(roots, key=lambda x:x['rank'])]
assert deeper['strategy']['focus'] == '7572' and order[:2] == ['6665', '7572']
assert len(set(order)) == len(order)
# A different reply preserves opportunity tracking, but invalidates the old PV.
other = serve(first, request(origin, 'red', 7, '0605313605048050'))[1]
assert other['strategy']['linked'] and other['strategy']['previousPv'] == 'none'

# The verified private line is longer than the shared TT line here. Check
# that a non-diagnostic worker exports the same third move to the next turn.
position = '890bcba80/000000000/0000a0900/e0e0e0e0e/000000000/00d000700/7000700d7/260060200/000000000/103454310'
verified = request(position, 'red', 7)
report = serve(verified)[0]
assert report['iterations'][-1]['rootVerification']['status'] == 'completed'
pv = report['result']['pv']
assert len(pv) >= 3
next_turn = request(position, 'red', 7, ''.join(pv[:2]))
assert serve(verified[:-2], next_turn)[1]['strategy']['previousPv'] == pv[2]

# No external history is needed when the reversible suffix itself links both moves.
for threads in (1, 2):
    first = request('start', 'red', 5, threads=threads)
    a = serve(first)[0]
    pv = a['result']['pv']
    assert len(pv) >= 3
    second = request('start', 'red', 5, ''.join(pv[:2]), threads=threads)
    b = serve(first[:-2], second)[1]
    assert b['strategy']['previousPv'] == pv[2]
    if b['config']['reversiblePlies'] == 2:
        suffix = a['position']['board'] + ',red,' + ''.join(pv[:2])
        args = request(b['position']['board'], 'red', 5, threads=threads, extra=['--reversible', suffix])
        assert serve(first, args)[1]['strategy']['previousPv'] == pv[2]

for flag in ('--opportunities', '--conversion', '--carry-pv'):
    bad = subprocess.run([ENGINE, *first, flag, '2'], capture_output=True, text=True, timeout=10)
    assert bad.returncode and flag in bad.stderr

# Strategic geometry and the conversion gate are symmetric under rotation
# with colour swap. Each classification stays inside the filtered root list.
def rotated(board):
    return board[::-1].translate(str.maketrans('123456789abcde', '89abcde1234567'))


def opposite(code):
    return ''.join(str(8 + i % 2 - int(v)) for i, v in enumerate(code))


cases = [
    ('890bcba00/080000000/00d0a090d/00e0e0e0e/e00000000/067000000/700070707/002060200/000000000/013454310',
     'red', 'opportunities', '7972'),
    ('000bcba00/080900000/0000a000d/0000e000e/e00709e00/060070700/708020017/002060000/000040000/01d054300',
     'black', 'opportunities', '5435'),
    ('000bcba00/080900000/0000a000d/0000e000e/e00700000/060970e00/708021007/002060000/000040000/01d054300',
     'red', 'opportunities', '3433'),
    ('000bc0a00/0009b0000/0000a000d/0007e000e/e00000000/000070000/788021007/009600003/000040000/001054000',
     'black', 'exchanges', '1619'),
    ('000bc0a00/0009b0000/0000a000d/0007e000e/e00000000/000070000/788021007/009600003/000040000/001054000',
     'black', 'advances', '8384'),
    ('000bc0a00/0000b0000/00007000d/00000000e/e09000000/000070000/788021007/009600003/000040000/001054000',
     'black', 'restrictions', '2436'),
]
for board, turn, category, move in cases:
    other = 'black' if turn == 'red' else 'red'
    for p, side, m in ((board, turn, move), (rotated(board), other, opposite(move))):
        normal = request(p, side, 3)
        flag = '--opportunities' if category == 'opportunities' else '--conversion'
        on, off, banned = serve(normal, normal + [flag, '0'], normal + ['--ban', m])
        assert m in on['strategy'][category], (category, m, on['strategy'])
        assert not off['strategy'][category] and m not in banned['strategy'][category]
        if category != 'opportunities':
            assert on['strategy']['ahead'] and not off['strategy']['ahead']
