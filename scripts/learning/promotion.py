"""Score color-swapped opening pairs and test a candidate's group-level advantage."""

from collections import Counter


RED_RESULT = {"1-0": 1, "1/2-1/2": 0, "0-1": -1}


def _one_sided_p(net_by_group):
    """Exact sign-flip distribution under exchangeable engine labels within each group."""
    observed = sum(net_by_group.values())
    counts = {0: 1}
    for net in net_by_group.values():
        if net == 0:
            continue
        next_counts = Counter()
        for score, ways in counts.items():
            next_counts[score + net] += ways
            next_counts[score - net] += ways
        counts = next_counts
    return sum(ways for score, ways in counts.items() if score >= observed) / sum(counts.values())


def assess(pairs, games, *, candidate="a"):
    """Count finished games. Compute score rate and significance from complete pairs only."""
    if candidate not in ("a", "b"):
        raise ValueError("candidate must be arena player a or b")
    scheduled = {}
    for pair in pairs:
        pair_id, opening = pair["id"], pair["opening"]
        opening_id, group = opening["id"], opening["group"]
        if not all(isinstance(x, str) and x for x in (pair_id, group, opening_id)):
            raise ValueError("invalid pair, opening or group id")
        if pair_id in scheduled:
            raise ValueError(f"duplicate scheduled pair: {pair_id}")
        scheduled[pair_id] = (opening_id, group)

    played = {pair_id: {} for pair_id in scheduled}
    finished = Counter()
    for game in games:
        pair_id, red, result = game["pairId"], game["red"], game["result"]
        if pair_id not in scheduled or scheduled[pair_id] != (game["openingId"], game["group"]):
            raise ValueError(f"unexpected pair or opening metadata: {pair_id}")
        if red not in ("a", "b") or red in played[pair_id]:
            raise ValueError(f"unexpected or repeated color assignment for {pair_id}: {red}")
        if result == "*":
            played[pair_id][red] = None
            continue
        if result not in RED_RESULT:
            raise ValueError(f"invalid game result for {pair_id}: {result}")
        outcome = RED_RESULT[result] * (1 if red == candidate else -1)
        played[pair_id][red] = outcome
        finished[outcome] += 1

    group_scores = Counter()
    complete_pairs = 0
    for pair_id, legs in played.items():
        if len(legs) == 2 and None not in legs.values():
            complete_pairs += 1
            group_scores[scheduled[pair_id][1]] += legs["a"] + legs["b"]
    # Signed W/D/L uses +1/0/-1. Convert to the standard win=1, draw=0.5 scoring.
    rate = 0.5 + sum(group_scores.values()) / (4 * complete_pairs) if complete_pairs else None
    return {
        "wins": finished[1], "draws": finished[0], "losses": finished[-1],
        "unfinished": 2 * len(scheduled) - sum(finished.values()),
        "completePairs": complete_pairs, "plannedPairs": len(scheduled),
        "groups": len(group_scores),
        "informativeGroups": sum(net != 0 for net in group_scores.values()),
        "pValue": _one_sided_p(group_scores) if complete_pairs else None,
        "scoreRate": rate, "allComplete": bool(scheduled) and complete_pairs == len(scheduled),
    }
