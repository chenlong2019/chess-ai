"""Protocol regressions for the resident up-to-five-piece solver."""
import random
import subprocess
import sys

graph, engine = sys.argv[1:]
horse = '000000000/0000c0000/00000b000/000000000/000000000/000000000/000000000/000000020/000000000/000500000'


def advance(board, move):
    x, y, tx, ty = map(int, move)
    cells = list(board.replace('/', ''))
    dest = ty*9+tx
    capture = cells[dest] != '0'
    cells[dest], cells[y*9+x] = cells[y*9+x], '0'
    return '/'.join(''.join(cells[i:i+9]) for i in range(0,90,9)), capture


def legal(board, side):
    return subprocess.check_output([engine,'legal',board,['red','black'][side]], text=True).split()


with subprocess.Popen([graph],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as worker:
    def query(board, side, origin=None, first=None, moves=(), bans=()):
        fields = [board,str(side),'5000',origin or board,str(side if first is None else first),
                  ''.join(moves) or '-',*bans]
        worker.stdin.write(' '.join(fields)+'\n')
        worker.stdin.flush()
        result = worker.stdout.readline().split()
        assert result[0]=='ok', (fields,result)
        return result[1],int(result[2]),int(result[3]),int(result[5]),int(result[6])

    origin = board = horse
    first = side = 1
    moves = []
    for i in range(35):
        m,score,d,size,hit = query(board,side,origin,first,moves)
        assert d==34-i and (score<0)==(side==1) and hit==int(i>0), (i,board,m,score,d,size,hit)
        if i==34:
            assert m=='none' and not legal(board,side)
            break
        assert m in legal(board,side)
        board,cap = advance(board,m)
        side ^= 1
        if cap:
            moves=[]
            origin,first=board,side
        else:
            moves.append(m)

    # Generate a legal reversible 59-ply suffix without repeating any layout.
    # At the leaf reject positions with captures or a one-move win.
    rng=random.Random(714)
    for attempt in range(100):
        board,side,moves,seen=horse,1,[],{(horse,1)}
        while len(moves)<59:
            options=[]
            for m in legal(board,side):
                child,cap=advance(board,m)
                if not cap and (child,side^1) not in seen:
                    options.append((m,child))
            if not options: break
            m,board=rng.choice(options)
            moves.append(m)
            side ^= 1
            seen.add((board,side))
        if len(moves)!=59: continue
        choices=legal(board,side)
        if not choices or any(advance(board,m)[1] or not legal(advance(board,m)[0],side^1) for m in choices): continue
        if not query(board,side)[1]: continue
        m,v,*_=query(board,side,horse,1,moves)
        assert v==0 and m in choices
        nxt,_=advance(board,m)
        assert query(nxt,side^1,horse,1,moves+[m])[:2]==('none',0)
        break
    else: raise AssertionError('missing clock boundary fixture')

    # B is the position immediately after Red's first check. A third
    # checking return to B is forbidden; Red is still free to deviate.
    a='000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000'
    cycle=['4333','3040','3343','4030']
    b,_=advance(a,cycle[0])
    sequence=cycle[1:]+cycle
    assert query(a,0,b,1,sequence)[0]!=cycle[0]
    assert query(a,0,b,1,sequence,[m for m in legal(a,0) if m!=cycle[0]])[:2]==('none',-1000)
    # Black's last evasion returns to A for the third time. Red has a winning
    # alternative and can no longer play the same check.
    move,score,*_=query(a,0,a,0,cycle*2)
    assert move in legal(a,0) and move!=cycle[0] and score>0, (move,score)
    worker.stdin.write(f"{b} 1 5000 {a} 0 {''.join(cycle*2+[cycle[0]])}\n")
    worker.stdin.flush()
    assert worker.stdout.readline().startswith('error illegal history move')
    a='00000c000/000000000/009000000/000000000/000000000/000000000/000100000/000000000/000000000/000050000'
    chase=['3626','2234','2636','3422']
    b,_=advance(a,chase[0])
    sequence=chase[1:]+chase
    assert query(a,0,b,1,sequence,[m for m in legal(a,0) if m!=chase[0]])[:2]==('none',-1000)
    # Non-aggressive threefold is a draw at the current node.
    quiet='00000c000/000000008/000000000/000000000/000000000/000000000/000000000/000000000/100000000/000050000'
    silent=['0807','8182','0708','8281']*2
    assert query(quiet,0,quiet,0,silent)[:2]==('none',0)
    after,_=advance(quiet,'0807')
    worker.stdin.write(f"{after} 1 5000 {quiet} 0 {''.join(silent)}0807\n")
    worker.stdin.flush()
    assert worker.stdout.readline().startswith('error history continues after a repetition draw')
    # Five pieces are accepted by the graph protocol. Hard positions may hit
    # the bounded-memory/time limit and must fall back without corrupting it.
    five='000bc0000/000000000/000000000/000000000/000000000/700000000/000000000/100000000/000000000/000500000'
    worker.stdin.write(f"{five} 0 250 {five} 0 -\n")
    worker.stdin.flush()
    result=worker.stdout.readline().split()
    assert result[0] in ('ok','limit'), result
    worker.stdin.close()
