"""Compare predicted continuations with play and follow advantages through a whole arena game."""
import argparse
from collections import Counter
import gzip
from hashlib import sha256
import json
from pathlib import Path

from nnue_teacher_v2 import play


def history_digest(row):
    return sha256(json.dumps(row['reversible'], sort_keys=True).encode()).hexdigest()


def positions(record):
    """Replay the opening too. Only actual captures reset the non-capture clock."""
    game = record['learning']
    board, turn = record['setup'], record['initialTurn']
    h = dict(origin=board, first=turn, moves=[])
    seen = {(board, turn)}
    n = game['prefixPlies']
    if n < 0 or n + len(game['timeline']) != len(record['moves']):
        raise ValueError('Timeline length disagrees with moves')
    for i, (side, *coords) in enumerate(record['moves']):
        if side != turn:
            raise ValueError(f'Side mismatch on ply {i + 1}')
        code = ''.join(map(str, coords))
        child, other, capture = play(board, turn, *coords)
        if i >= n:
            step = game['timeline'][i - n]
            if (i + 1, board, turn, code) != (step['ply'], step['board'], step['turn'], step['code']):
                raise ValueError(f'Replay mismatch on ply {i + 1}')
            yield dict(id=f"{game['pairId']}:{game['red']}:{i + 1}", board=board, turn=turn, reversible=h,
                       quietPlies=len(h['moves']), code=code, ply=i + 1, capture=capture, repeat=(child, other) in seen)
        board, turn = child, other
        if capture:
            seen.clear()
            h = dict(origin=board, first=turn, moves=[])
        else:
            h = {**h, 'moves': [*h['moves'], code]}
        seen.add((board, turn))
    if turn != record['turn']:
        raise ValueError('Incorrect final side')


def continuation(steps, i, lag=2):
    """Compare only when *every* earlier ply in the predicted line was played."""
    if lag < 2 or lag % 2:
        raise ValueError('Need a whole number of turns')
    if i < lag:
        return 'start', None
    past = steps[i - lag]
    pv = past.get('pv', [])
    if len(pv) <= lag:
        return 'unknown', None
    if past['turn'] != steps[i]['turn'] or pv[0] != past['code']:
        raise ValueError('PV does not belong to the recorded move')
    for j in range(1, lag):
        if pv[j] != steps[i - lag + j]['code']:
            return ('deviation' if j % 2 else 'alreadyChanged'), None
    step = steps[i]
    if step.get('source') or not step.get('depth'):
        return 'noDecision', pv[lag]
    return ('kept' if pv[lag] == step['code'] else 'changed'), pv[lag]


def red_score(result, turn):
    """Use ordinary teacher scores only. A gap interrupts a run of evidence."""
    if 'unusable' in result or result.get('unit') != 'cp':
        return None
    return result['value'] * (1 if turn == 'red' else -1)


def advantage(samples, color, threshold=150, span=5):
    """First sustained advantage, then the first sustained return to parity or worse."""
    leading = lost = 0
    first = None
    for ply, cp_red in samples:
        cp = cp_red if cp_red is None or color == 'red' else -cp_red
        if first is None:
            leading = leading + 1 if cp is not None and cp >= threshold else 0
            if leading == span:
                first = ply
        else:
            lost = lost + 1 if cp is not None and cp <= 0 else 0
            if lost == span:
                return first, ply
    return first, None


def game_summary(record, grades=None, histories=None):
    game = record['learning']
    players = game['players']
    seat = game['red']
    opponent = 'b' if seat == 'a' else 'a'
    sides = {'red': players[seat]['name'], 'black': players[opponent]['name']}
    stats = {color: Counter() for color in sides}
    samples = []
    steps = game['timeline']
    for i, r in enumerate(positions(record)):
        counts = stats[r['turn']]
        counts['plies'] += 1
        counts['revisited'] += r['repeat']
        if i >= 2 and not r['capture'] and not steps[i].get('source'):
            prev, code = steps[i - 2]['code'], r['code']
            counts['returned'] += code == prev[2:] + prev[:2]
        for lag in (2, 4, 6):
            event, _ = continuation(steps, i, lag)
            counts[f'{lag}_{event}'] += 1
        if grades is not None:
            if histories is not None and histories.get(r['id']) != history_digest(r):
                raise ValueError('Teacher history does not match this record')
            score = grades[r['id']]['free']
            samples.append((r['ply'], red_score(score, r['turn'])))
    results = []
    for color, name in sides.items():
        summary = dict(pair=game['pairId'], red=game['red'], color=color, player=name, reason=game['reason'],
                       outcome=game['result'], counts=dict(stats[color]))
        if grades is not None:
            summary['leadAt'], summary['lostAt'] = advantage(samples, color)
        results.append(summary)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dir', type=Path, required=True, help='Arena output with summary.json')
    parser.add_argument('--grades', type=Path, help='Fairy-Stockfish free scores and history hashes (.json.gz)')
    args = parser.parse_args()
    metadata = json.loads((args.dir / 'summary.json').read_bytes())
    scores = histories = None
    if args.grades:
        data = json.loads(gzip.decompress(args.grades.read_bytes()))
        scores, histories = data['scores'], data['histories']
    for item in metadata['games']:
        record = json.loads((args.dir / item['file']).read_bytes())
        for summary in game_summary(record, scores, histories):
            print(json.dumps(summary, ensure_ascii=False))


if __name__ == '__main__':
    main()
