// A reversible line includes its origin so the CLI can verify the requested board.
export function ruleHistoryArgs(reversible, quietPlies = reversible?.moves?.length ?? 0) {
    if (!Number.isInteger(quietPlies) || quietPlies < 0 || quietPlies > 60)
        throw Error('连续未吃子半回合数必须在 0 到 60 之间');
    const args = ['--quiet-plies', String(quietPlies)];
    if (reversible === undefined) return args;
    if (!reversible || typeof reversible.origin !== 'string' ||
        !/^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/.test(reversible.origin) ||
        !['red', 'black'].includes(reversible.first) || !Array.isArray(reversible.moves) ||
        reversible.moves.length !== quietPlies || !reversible.moves.every(m => typeof m === 'string' && /^[0-8][0-9][0-8][0-9]$/.test(m)))
        throw Error('连续未吃子历史与计数不符或着法无效');
    args.push('--reversible', [reversible.origin, reversible.first, reversible.moves.join('') || '-'].join(','));
    return args;
}
