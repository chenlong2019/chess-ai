"""Regenerate the full small base, verify on disk, then test the live lookup protocol."""
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys
import tempfile

exe, engine = sys.argv[1:]


def run(*args, lines=()):
    return subprocess.check_output([exe, *args], input=''.join(s+'\n' for s in lines), text=True).splitlines()


def advance(board, move):
    x, y, u, v = map(int, move)
    chars = list(board)
    capture = chars[v*10+u] != '0'
    chars[v*10+u], chars[y*10+x] = chars[y*10+x], '0'
    return ''.join(chars), capture


def request(board, side, moves='', extra=''):
    origin, first = board, side
    for i in range(0, len(moves), 4):
        board, capture = advance(board, moves[i:i+4])
        assert not capture
        side ^= 1
    return f"{board} {side} {origin} {first} {moves or '-'} {extra}".rstrip()


def build(directory, op, *targets):
    rows = [json.loads(s) for s in run(op, directory, *targets)]
    assert all(r['valid']==r['wins']+r['draws']+r['losses']+r['pending'] for r in rows)
    return {r['name']: {k:v for k,v in r.items() if k not in ('ms','passes')} for r in rows}


catalog = [s.split() for s in run('list')]
assert len({r[0] for r in catalog}) == len({r[1] for r in catalog}) == len(catalog)
assert Counter(int(r[2]) for r in catalog) == {2:1, 3:6, 4:42, 5:177}
assert sum(int(r[3]) for r in catalog if r[2]=='5') == 3001120020
guards = [s.split() for s in run('list', '--horse-guards')]
assert Counter(int(r[2]) for r in guards) == {6:8, 7:4, 8:1}
assert len({r[1] for r in catalog + guards}) == len(catalog) + len(guards)
assert sum(int(r[3]) for r in guards) == 21576150
horse = '000000000/0000c0000/00000b000/000000000/000000000/000000000/000000000/000000020/000000000/000500000'
mate = '00000c000/000010000/000000000/000000000/000000000/000000000/000000000/000000000/000500000/000000000'
cannon = '0000c0000/000000000/600000000/000000000/000000000/000000000/000000000/000000000/000500000/000000000'
check = '000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000'
chase = '00000c000/000000000/009000000/000000000/000000000/000000000/000100000/000000000/000000000/000050000'
five = '0000c0000/0000b0000/000000000/000070000/000000000/000000000/000000000/000000000/000040000/000050000'
unknown = '0008c0000/000000000/100000000/000000000/000000000/000000000/000000000/000400000/000500000/000000000'
clock = ('4140778940413938414089685241383741506876404176844142847642527688524288694252694852423738424148564140'
         '3837404156774151775651525635525137385041354351504331504038484030311041501022303122345041485831303415'
         '413215233040234232415848403042234152')
assert len(clock)==59*4
with tempfile.TemporaryDirectory() as tmp:
    directory = Path(tmp) / '本地残局表 test'
    base = build(directory, 'build')
    assert len(base)==49 and not any(r['pending'] for r in base.values())
    assert sum(r['valid'] for r in base.values() if r['pieces']==3)==17778
    assert sum(r['valid'] for r in base.values() if r['pieces']==4)==6460047
    assert base['R-H']['rules']==1597
    assert build(directory, 'verify')==base
    # Retain the entire home palace through both possible captures. A horse
    # taken by the defending king must never inherit the bare-horse win.
    targets = ('EEAA-', 'EEAA-A', 'HEEAA-', 'HEEAA-A')
    extended = build(directory, 'build', *targets)
    assert extended['HEEAA-A']['valid'] == 3918384 and extended['HEEAA-A']['distance'] == 38
    assert all(row['pending'] == 0 for row in extended.values())
    assert build(directory, 'verify', *targets) == extended
    full = horse[:-19] + '000040000/003504300'
    exposed = full.replace('000000020','000000000').replace('0000c0000','0000c2000')
    assert run('probe', directory, lines=[request(full,0),request(full,1),request(full,0,extra='7756'),
        request(exposed,1),request(full.replace('020/','010/'),0)]) == [
        'ok 7756 1 27','ok 4142 -1 30','miss','ok 4151 0 0','miss']
    strategy = '0000c0000/000000000/100000000/000000000/000000000/000000000/009000000/000000000/000500000/000000000'
    for budget in ('0', '-1', '16000001', '1.5'):
        assert subprocess.run([exe,'review',directory,budget],capture_output=True).returncode!=0
    assert run('review',directory,'1',lines=[request(strategy,0)])==['miss']
    certificate = run('review',directory,'40000',lines=[request(strategy,0),request(strategy,0,'3837'),
        request(strategy,0,extra='hint=3837'),request(cannon,0,'02034041')])
    assert certificate[0].startswith('win 3837 1 ') and certificate[1].startswith('win ') and ' -1 ' in certificate[1]
    assert all(error.startswith('error ') for error in certificate[2:])
    more = build(directory, 'build', 'RA-P', 'AP-A')
    assert more['RA-P']['rules']==24 and more['AP-A']['valid']==64854
    assert more['RA-P']['ranked']==24 and more['RA-P']['cycles']==12
    raw = (directory/'RA-P.xqt').read_bytes()
    ranks = directory/'RA-P.xqr'
    data = ranks.read_bytes()
    assert data[:4]==b'XQR1' and data[16:20]==raw[12:16]
    bound = 24+140530+4*(140530//16384)
    assert data[bound]==64+21
    assert build(directory, 'build', '--proof-workers', '3', 'RA-P', 'AP-A')==more
    assert (directory/'RA-P.xqt').read_bytes()==raw and ranks.read_bytes()==data
    assert build(directory, 'verify', '--proof-workers', '2', 'RA-P', 'AP-A')==more
    # The pawn must eventually vary. A banned reply must not come back as a
    # table hit, even if the caller forgets to pass the current ban list.
    pivot = '00000c000/000000000/000000000/000000000/000000000/000000000/000e00000/000500000/000140000/000000000'
    cycle = ['3747','3646','4737','4636','3747','3646','4737']
    requests = [request(pivot,0,''.join(cycle[:i])) for i in range(len(cycle)+1)]
    expected = [f'ok {m} {1 if i%2==0 else -1} 0' for i,m in enumerate(cycle)]+['miss']
    assert run('probe',directory,lines=requests)==expected
    assert run('probe',directory,lines=[requests[1]+' 3646',requests[-1]+' prove'])==['miss','miss']
    for broken in [None, data[:-1], b'XQR2'+data[4:], data[:16]+bytes([data[16]^1])+data[17:],
                   data[:bound]+bytes([data[bound]^1])+data[bound+1:]]:
        if broken is None:
            ranks.unlink()
        else:
            ranks.write_bytes(broken)
        assert run('probe',directory,lines=requests[:2])==[expected[0],'miss']
        assert subprocess.run([exe,'verify',directory,'RA-P'],capture_output=True).returncode!=0
    assert build(directory,'upgrade','RA-P','AP-A')==more
    assert (directory/'RA-P.xqt').read_bytes()==raw and ranks.read_bytes()==data
    stale = directory/'AP-A.xqr'
    stale.write_bytes(data)
    assert subprocess.run([exe,'verify',directory,'AP-A'],capture_output=True).returncode!=0
    assert build(directory,'upgrade','AP-A')['AP-A']==more['AP-A'] and not stale.exists()
    for workers in ('0','9','-1','2.5','two'):
        assert subprocess.run([exe,'verify',directory,'--proof-workers',workers,'RA-P'],capture_output=True).returncode!=0
    assert run('probe',directory,lines=[request(cannon,0),request(cannon,0,'0203404103024140'),
        request(cannon,0,'0203404103024140'*2),request(mate,1),request(check,0,'4333304033434030'*2),
        request(chase,0,'3626223426363422'*2),request(horse,1,clock),request(horse,1,clock+'2342'),
        request(five,0),request(five,0,extra='4342'),request(five,0,extra='hint=4847'),request(unknown,0),
        request(unknown,0,extra='hint=0242'),request(unknown,0,extra='hint=0233'),
        request(unknown,0,extra='0242 hint=0242')]) == [
        'ok 0200 0 0','ok 0200 0 0','miss','miss','miss','miss','miss','miss','ok 4342 1 19',
        'miss','ok 4342 1 19','miss','hint 0242','miss','miss']
    # The same board has a win on a fresh clock but not a usable proof at ply 59.
    late = request(horse,1,clock).split()[0]
    assert run('probe',directory,lines=[request(late,0)])==['ok 2335 1 17']
    verified = run('probe',directory,lines=[request(horse,1,clock,'prove'),
        request(check,0,'4333304033434030'*2,'prove'),request(chase,0,'3626223426363422'*2,'prove'),
        request(horse,1,clock+'2342','prove'), request(unknown,0,extra='prove hint=0242')])
    tag, move, result, nodes = verified[0].split()
    assert tag=='proof' and result=='0' and 0<int(nodes)<=2048
    assert move in subprocess.check_output([engine,'legal',late,'red'],text=True).split()
    assert verified[1:]==['miss','miss','miss','hint 0242']
    errors = run('probe',directory,lines=['bad',f'{horse} 1 {horse} 1 0000',
        f'{horse} 1 {horse} 0 -',request(cannon,0,'0203404103024140'*2+'0203'), request(cannon,0)])
    assert all(e.startswith('error ') for e in errors[:-1]) and errors[-1].startswith('ok ')
    # Follow the actual choices until the next capture or terminal. Every
    # non-capture must consume exactly one ply of the certificate.
    seq, board, side = '', horse, 1
    for d in range(26,0,-1):
        tag, move, outcome, left = run('probe',directory,lines=[request(horse,1,seq)])[0].split()
        assert tag=='ok' and int(left)==d and int(outcome)==(1 if side==0 else -1)
        legal = subprocess.check_output([engine,'legal',board,('red','black')[side]],text=True).split()
        assert move in legal
        board, capture = advance(board,move)
        side ^= 1
        seq += move
        assert d==1 or not capture
    assert capture or not subprocess.check_output([engine,'legal',board,('red','black')[side]],text=True).split()
    # A broken page must never be used to answer a live request. A full
    # verification also rejects damage in a page unrelated to the query.
    file = directory/'C-.xqt'
    data = file.read_bytes()
    assert data[:4]==b'XQT2'
    for broken in [data[:-1], b'XQT1'+data[4:],data[:20]+bytes([data[20]^1])+data[21:]]:
        file.write_bytes(broken)
        assert run('probe',directory,lines=[request(cannon,0)])==['miss']
        assert subprocess.run([exe,'verify',directory,'C-'],capture_output=True).returncode!=0
    file.unlink()
    assert run('probe',directory,lines=[request(cannon,0)])==['miss']
