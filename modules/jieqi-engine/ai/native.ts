import { kinds, type SearchPosition } from './probability.ts';
import { DEFAULT_TIME_MS, searchDepth, type SearchOptions } from './search.ts';

/** JQ1。正数为红，负数为黑。1～7 表示车马象士炮兵将，8～13 只编码暗子的原位走法。
 * 仅逐字段传递当前棋手能看到的搜索输入，永不序列化整个 Game 或 Move。
 */
export function nativeInput(position: SearchPosition, options: Pick<SearchOptions, 'timeMs' | 'maxDepth'> = {}) {
  const { board, turn, keys, quietPlies, moves, result, own, enemy, enemyPublic } = position;
  const time = options.timeMs ?? DEFAULT_TIME_MS;
  if (!Number.isFinite(time) || time < 0 || time > 60000) throw new RangeError('Invalid Jieqi time budget');
  const fields = [
    'JQ1', Math.floor(time), searchDepth(options.maxDepth), turn, Number(!!result), quietPlies,
    ...board.map(p => {
      if (!p) return 0;
      const code = p.hidden ? 8 + kinds.indexOf(p.origin) : p.kind === 'king' ? 7 : 1 + kinds.indexOf(p.kind);
      return p.side === 'red' ? code : -code;
    }),
    ...[own, enemy, enemyPublic].flatMap(bag => kinds.map(kind => bag[kind])),
    keys.length,
  ];
  for (let i = 0; i < keys.length; i++) {
    fields.push(keys[i]);
    if (i) fields.push(moves[i - 1].side, Number(moves[i - 1].check));
  }
  return fields.join(' ') + '\n';
}
