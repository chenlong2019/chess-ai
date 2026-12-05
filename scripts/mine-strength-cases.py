"""Mine the archived games using an external Fairy-Stockfish large-board UCI binary."""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
START = "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321"
LOSS = "0000c0000/000000000/0009000d0/0e0000000/000000000/000007000/000000000/000002000/006000000/000500000"

def apply(board, move):
    x,y,tx,ty = map(int, move)
    rows = [list(r) for r in board.split("/")]
    assert rows[y][x] != "0"
    rows[ty][tx], rows[y][x] = rows[y][x], "0"
    return "/".join("".join(r) for r in rows)

def coord(move):
    x,y,tx,ty = map(int,move)
    return f"{chr(97+x)}{10-y}{chr(97+tx)}{10-ty}"

def fen(board):
    rows = ["".join("1RNBAKCPrnbakcp"[int(p,16)] for p in row) for row in board.split("/")]
    return "/".join(re.sub("1+", lambda m:str(len(m[0])),row) for row in rows)+" w - - 0 1"

def positions():
    loss = json.loads((ROOT/"docs/efficiency-loss-v1.json").read_text(encoding="utf-8-sig"))
    board, history = LOSS, []
    for i, move in enumerate(loss["moves"].split()):
        if i%2 or i>=80:
            yield f"loss-{i+1}", LOSS, history.copy(), board, move
        board = apply(board,move)
        history.append(move)
    assert [[int(p,16) for p in r] for r in board.split("/")] == loss["finalBoard"]
    for line in (ROOT/"docs/xiangqi-web-turns.jsonl").read_text(encoding="utf8").splitlines():
        game=json.loads(line)
        file=game["file"]
        if game["rows"][0]["ply"] != 2: continue  # opening-book prefix missing from this archive
        history=[f"{file}6{file}5"]
        board=apply(START,history[0])
        for row,following in zip(game["rows"],game["rows"][1:]):
            assert row["board"] == board
            nxt=following["board"]
            diffs=[(i%9,i//9,b) for i,(a,b) in enumerate(zip(board.replace("/",""),nxt.replace("/",""))) if a!=b]
            x,y=next((x,y) for x,y,b in diffs if b=="0")
            tx,ty=next((x,y) for x,y,b in diffs if b!="0")
            move=f"{x}{y}{tx}{ty}"
            yield f"opening-{file}-{row['ply']}", START, history.copy(), board, move
            board=apply(board,move)
            history.append(move)

def main():
    depth=int(sys.argv[2]) if len(sys.argv)>2 else 10
    # Optional ID=MOVE evaluates a different candidate without changing the archive.
    selected=dict(arg.partition("=")[::2] for arg in sys.argv[3:])
    with subprocess.Popen([sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        def send(cmd):
            proc.stdin.write(cmd+"\n")
            proc.stdin.flush()
        def until(prefix):
            for line in proc.stdout:
                yield line.strip()
                if line.startswith(prefix): return
            raise RuntimeError("reference engine exited")
        send("uci")
        options=list(until("uciok"))
        ident=next(s[8:] for s in options if s.startswith("id name "))
        send("setoption name UCI_Variant value xiangqi")
        send("setoption name Threads value 1")
        def search(position, restrict=""):
            send("ucinewgame")
            send("isready")
            list(until("readyok"))
            send(position)
            send(f"go depth {depth}"+(" searchmoves "+restrict if restrict else ""))
            info=None
            for line in until("bestmove"):
                if line.startswith(f"info depth {depth} ") and " pv " in line:
                    m=re.search(r"score (cp|mate) (-?\d+)",line)
                    info=dict(unit=m[1],score=int(m[2]),pv=line.split(" pv ")[1].split())
                if line.startswith("bestmove"): best=line.split()[1]
            assert info and info["pv"][0]==best, (position, restrict, info, best)
            return info
        try:
            for key,start,history,board,move in positions():
                if selected and key not in selected: continue
                candidate=selected.get(key) or move
                position="position fen "+fen(start)+" moves "+" ".join(map(coord,history))
                top=search(position)
                played=top if top["pv"][0]==coord(candidate) else search(position,coord(candidate))
                print(json.dumps(dict(id=key,reference=ident,depth=depth,start=start,history=history,board=board,
                    red=len(history)%2==0,played=candidate,top=top,actual=played)),flush=True)
        finally:
            send("quit")

if __name__=="__main__": main()