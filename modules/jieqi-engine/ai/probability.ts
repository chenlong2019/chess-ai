import { initialRoles, opposite, type PublicGame, type Role, type RulePosition } from '../rules.ts';

// 兵为 100 分。牌池只记录未知身份的数量，不为某一格猜一张固定的底牌。
export const material = { rook: 900, horse: 400, elephant: 200, advisor: 200, cannon: 500, pawn: 100, king: 0 } as const;
export const kinds: readonly Role[] = [...new Set(initialRoles)];
export type Counts = Readonly<Record<Role, number>>;
export type SearchPosition = RulePosition & {
  own: Counts;
  enemy: Counts;
  // 对手不知道被我方暗吃的子是什么。模拟其决策时必须用这个较宽的分布。
  enemyPublic: Counts;
};

const emptyBag = () => ({ rook: 0, horse: 0, elephant: 0, advisor: 0, cannon: 0, pawn: 0 });
function fullBag() {
  const counts = emptyBag();
  for (const kind of initialRoles) counts[kind]++;
  return counts;
}

/** 在裁判侧完成过滤。跨线程传递的只有棋面、牌数和判定重复/长将所需的历史。 */
export function positionForAI(game: PublicGame): SearchPosition {
  const counts = { red: fullBag(), black: fullBag() };
  const taken = emptyBag();
  for (const piece of game.board) {
    if (piece && !piece.hidden && piece.kind !== 'king') counts[piece.side][piece.kind]--;
  }
  for (const { side, captured } of game.moves) {
    if (!captured) continue;
    if (captured.wasHidden) {
      // 自己失去的暗子仍在未知集合中，连身份字段都不读取。
      if (side === game.turn && captured.kind !== 'hidden') taken[captured.kind]++;
    } else if (captured.kind !== 'king') counts[captured.side][captured.kind]--;
  }
  const own = counts[game.turn], enemyPublic = counts[opposite(game.turn)];
  const enemy = { ...enemyPublic };
  for (const k of kinds) {
    enemy[k] -= taken[k];
    if (own[k] < 0 || enemy[k] < 0) throw new Error('揭棋已知棋种数量超过初始牌组');
  }
  const { board, turn, keys, quietPlies, result } = game;
  const length = Math.max(0, keys.length - 1);
  const moves = length ? game.moves.slice(-length).map(({ side, check }) => ({ side, check })) : [];
  return { board, turn, result, keys, quietPlies, moves, own, enemy, enemyPublic };
}

export function distribution(counts: Counts) {
  let size = 0, total = 0;
  for (const kind of kinds) {
    size += counts[kind];
    total += counts[kind] * material[kind];
  }
  const outcomes = kinds.filter(kind => counts[kind] > 0).map(kind => ({
    kind, probability: counts[kind] / size,
    // 不放回。揭开一枚后，剩下的暗子也要随之重新估值。
    remainingMean: size > 1 ? (total - material[kind]) / (size - 1) : 0,
  }));
  return { size, mean: size ? total / size : 0, outcomes };
}
