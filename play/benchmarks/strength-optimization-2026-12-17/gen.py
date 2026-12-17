#!/usr/bin/env python3
"""Generate colour-swapped arena plans from the frozen 360-start pool."""
import argparse, gzip, json, pathlib, random

ROOT = pathlib.Path(__file__).resolve().parents[3]
POOL = ROOT / 'play/benchmarks/search-quality-2026-12-14/positions.json.gz'
BASE = ROOT / 'modules/xiangqi-engine/build/release/baseline-current.exe'
OUT = ROOT / 'play/benchmarks/strength-optimization-2026-12-17'

CONFIGS = {
    'stable': dict(rootVerification=True, forwardPruning=True, singularExtension=True, rootHeuristics=True),
    'quality': dict(threatOrdering=True, cycleSearch=True, tacticalVerification=True),
    'all': dict(rootVerification=True, forwardPruning=True, singularExtension=True, rootHeuristics=True,
                threatOrdering=True, cycleSearch=True, tacticalVerification=True),
    'rootverification': dict(rootVerification=True),
    'rootheuristics': dict(rootHeuristics=True),
    'forwardpruning': dict(forwardPruning=True),
    'singularextension': dict(singularExtension=True),
}

def openings(count, seed=20261217):
    data = json.load(gzip.open(POOL, 'rt', encoding='utf8'))['newgames']
    by_phase = {}
    for p in data:
        by_phase.setdefault(p['phase'], []).append(p)
    picks = []
    phases = ('opening', 'middlegame', 'endgame')
    for i, phase in enumerate(phases):
        group = sorted(by_phase[phase], key=lambda p: p['id'])
        rng = random.Random(f'{seed}-{phase}')
        quota = count // len(phases) + (i < count % len(phases))
        picks += rng.sample(group, min(quota, len(group)))
    return [dict(id=p['id'], group=p['group'], phase=p['phase'],
                 board=p['rootBoard'], turn=p['rootTurn'], moves=p['prefixMoves']) for p in picks]

def plan(name, config, starts, time_ms=200, threads=1, concurrency=6, engine=None):
    engine = engine or BASE
    return {
        'version': 3,
        'engine': str(BASE),
        'output': str(OUT / 'games' / name),
        'maxPlies': 320,
        'concurrency': concurrency,
        'resume': True,
        'search': {'depth': 32, 'timeMs': time_ms, 'threads': threads},
        'players': {
            'a': {'name': 'current', 'engine': str(BASE), 'weights': None},
            'b': {'name': name, 'engine': str(engine), 'weights': None, 'search': config},
        },
        'pairs': [{'id': f'p{i+1:03d}', 'opening': o} for i, o in enumerate(starts)],
    }

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--count', type=int, default=24)
    ap.add_argument('--configs', nargs='*', default=list(CONFIGS))
    ap.add_argument('--time-ms', type=int, default=200)
    ap.add_argument('--threads', type=int, default=1)
    ap.add_argument('--concurrency', type=int, default=6)
    ap.add_argument('--candidate', default=None, help='candidate exe for config=none runs')
    ap.add_argument('--base-config', default=None, choices=list(CONFIGS),
                    help='shared switches applied to both players')
    ap.add_argument('--tag', default='')
    ap.add_argument('--resume', action='store_true')
    args = ap.parse_args()
    starts = openings(args.count)
    (OUT / 'plans').mkdir(parents=True, exist_ok=True)
    for name in args.configs:
        config = CONFIGS[name] if name in CONFIGS else {}
        engine = pathlib.Path(args.candidate) if name == 'none' and args.candidate else BASE
        p = plan(name + args.tag, config, starts, args.time_ms, args.threads, args.concurrency, engine)
        p['resume'] = args.resume
        if args.base_config:
            p['search'].update(CONFIGS[args.base_config])
            # Player overrides sit on top of the shared switches.
            p['players']['b']['search'] = {**CONFIGS[args.base_config], **config}
        if name == 'none' and args.candidate:
            p['players']['a']['engine'] = str(BASE)
            p['players']['b']['name'] = 'candidate' + args.tag
        path = OUT / 'plans' / f'{name + args.tag}.json'
        path.write_text(json.dumps(p, indent=2, ensure_ascii=False), encoding='utf8')
        print(path, len(p['pairs']), 'starts ->', 2 * len(p['pairs']), 'games')

if __name__ == '__main__':
    main()
