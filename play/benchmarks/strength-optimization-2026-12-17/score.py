#!/usr/bin/env python3
"""Score an arena summary from player b's point of view."""
import argparse, json, pathlib, random, sys

OUT = pathlib.Path(__file__).resolve().parent

def score(path):
    s = json.loads(pathlib.Path(path).read_text(encoding='utf8'))
    games = s['games']
    wins = draws = losses = 0
    undecided = 0
    for g in games:
        r, red = g['result'], g['red']
        if r == '*':
            undecided += 1
            continue
        if r == '1/2-1/2':
            draws += 1
            continue
        b_red = red == 'b'
        won = (r == '1-0' and b_red) or (r == '0-1' and not b_red)
        wins += won
        losses += not won
    total = wins + draws + losses
    rate = (wins + 0.5 * draws) / total if total else float('nan')
    # Paired bootstrap over start ids, 20000 resamples, seed fixed.
    return dict(games=len(games), decided=total, wins=wins, draws=draws, losses=losses,
                undecided=undecided, scoreRate=rate,
                winRate=wins / total if total else float('nan'))

def points(game):
    """Player b's points in one game, or None when undecided."""
    result, red = game['result'], game['red']
    if result == '*':
        return None
    if result == '1/2-1/2':
        return 0.5
    return 1.0 if (result == '1-0') == (red == 'b') else 0.0

def paired_interval(path, draws=20000, seed=20261217):
    """Resample colour-swapped start pairs, not individual games."""
    games = json.loads(pathlib.Path(path).read_text(encoding='utf8'))['games']
    groups = {}
    for game in games:
        groups.setdefault(game['pairId'], []).append(game)
    keys = sorted(groups)
    values = [(sum(p for g in groups[k] if (p := points(g)) is not None),
               sum(1 for g in groups[k] if points(g) is not None)) for k in keys]
    values = [(s, n) for s, n in values if n]
    rng = random.Random(seed)
    totals = []
    total_games = sum(n for _, n in values)
    for _ in range(draws):
        s = n = 0
        for _ in keys:
            v, m = values[rng.randrange(len(values))]
            s += v
            n += m
        totals.append(s / n if n else 0)
    totals.sort()
    return totals[int(0.025 * draws)], totals[int(0.975 * draws)], total_games

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('names', nargs='*')
    args = ap.parse_args()
    names = args.names or sorted(p.parent.name for p in (OUT / 'games').glob('*/summary.json'))
    for name in names:
        path = OUT / 'games' / name / 'summary.json'
        if not path.exists():
            print(name, 'no summary')
            continue
        s = score(path)
        lo, hi, _ = paired_interval(path)
        print(f"{name:28s} {s['wins']:3d}W {s['draws']:3d}D {s['losses']:3d}L  "
              f"score={s['scoreRate']*100:6.2f}%  95%CI=[{lo*100:5.2f}%,{hi*100:5.2f}%]  "
              f"win={s['winRate']*100:5.2f}%  games={s['games']} undecided={s['undecided']}")

if __name__ == '__main__':
    main()
