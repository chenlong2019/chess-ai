import { checkDescription, explainStep, positionText } from './narration.ts';
import { inCheck, kind, legal, other, pieceName, play, readGame, sideName,
  type Finish, type GameInput, type Position, type Step } from './position.ts';

export { iccs, initialFen, readGame, toFen, type Board, type Finish, type GameInput, type Side } from './position.ts';

/** The score is ALWAYS for the side to move in the final position. */
export type PikafishLine = { move: string; depth: number; reply?: string } & (
  | { cp: number; matePlies?: never } | { matePlies: number; cp?: never }
);

export interface Commentary {
  /** Safe to show while thinking. Does not give away the recommended move. */
  summary: string;
  previous?: string;
  evaluation?: string;
  variation?: string;
  depth?: number;
  finished: boolean;
  text: string;
}

export function finishOf(position: Position): Finish | undefined {
  const {cells, turn} = position;
  const canPlay = cells.some((p, from) => p && cells.some((_, to) => legal(position, from, to)));
  if (!canPlay) return inCheck(cells, turn) ? 'mate' : 'stalemate';
  if (!cells.some(p => [1, 2, 6, 7].includes(kind(p)))) return 'draw';
}

function finishText(result: Finish, position: Position, last?: Step) {
  if (result === 'red-resigned') return '红方认输，黑方获胜。';
  if (result === 'black-resigned') return '黑方认输，红方获胜。';
  const loser = sideName(position.turn), winner = sideName(other(position.turn));
  const prefix = last ? `${sideName(last.before.turn)}${last.name}，` : '';
  if (result === 'draw') return `${prefix}双方和棋。`;
  if (result === 'mate') return `${prefix}${checkDescription(position, last)}，${loser}无着可解，${winner}绝杀获胜。`;
  if (result === 'stalemate') return `${prefix}${loser}虽未被将军，却已无棋可走，${winner}困毙对手。`;
  return `${loser}没有棋规允许的着法，${winner}获胜。`;
}

function evaluation(position: Position, line: PikafishLine) {
  const score = line.matePlies ?? line.cp;
  const stronger = sideName(score > 0 ? position.turn : other(position.turn));
  if (line.matePlies !== undefined) return `${stronger}有杀棋机会`;
  if (line.depth < 6) return '初步判断';
  const lead = Math.abs(score);
  return lead < 60 ? '局势接近' : stronger + (lead < 150 ? '稍优' : lead < 350 ? '占优' : '优势明显');
}

function validLine(line: PikafishLine) {
  return Number.isInteger(line.depth) && line.depth > 0 && (line.matePlies !== undefined
    ? line.cp === undefined && Number.isInteger(line.matePlies) && line.matePlies !== 0 : Number.isFinite(line.cp));
}

function tryMove(position: Position, code: string) {
  try { return play(position, code); } catch { return undefined; }
}

/** One snapshot in, one explanation out. Nothing is read from an app, network or global game. */
export function explainGame(input: GameInput, line?: PikafishLine): Commentary {
  return explainSnapshot(readGame(input), line);
}

/** Reuse the exact validated position across an asynchronous engine search. */
export function explainSnapshot({current, previous, last, finish}: ReturnType<typeof readGame>, line?: PikafishLine): Commentary {
  const result = finish ?? finishOf(current);
  if (result) {
    const summary = finishText(result, current, last);
    return {summary, finished:true, text:summary};
  }
  let summary = last ? `${sideName(last.before.turn)}${last.name}，${explainStep(last, previous)}。` : positionText(current) + '。';
  const best = line && validLine(line) && tryMove(current, line.move);
  const prior = previous ? `${sideName(previous.before.turn)}${previous.name}，${explainStep(previous)}。` : undefined;
  if (!best || !line) return {summary, previous:prior, finished:false, text:summary};

  const side = sideName(current.turn);
  const nextResult = finishOf(best.after);
  const outlook = nextResult ? undefined : evaluation(current, line);
  if (nextResult === 'mate') summary += `${side}有一步杀。`;
  else if (nextResult === 'stalemate') summary += `${side}有机会一步困毙对手。`;
  else if (last && best.captured && best.to === last.to) {
    summary += last.captured ? `不过${side}能立即吃回${pieceName(best.captured)}。` : `这枚${pieceName(best.captured)}正受攻击。`;
  } else if (best.captured && [1, 2, 6].includes(kind(best.captured))) {
    summary += `要留意${pieceName(best.captured)}正受攻击。`;
  }
  const reply = !nextResult && line.reply ? tryMove(best.after, line.reply) : undefined;
  function continuation(step: Step, prior: Step | undefined, verb: string, result?: Finish) {
    const start = `${sideName(step.before.turn)}${verb}${step.name}，`;
    if (result === 'mate') return `${start}${checkDescription(step.after, step)}，对方无着应将，形成绝杀。`;
    if (result === 'stalemate') return `${start}困毙对手。`;
    if (result === 'draw') return `${start}双方都已没有进攻子力，和棋。`;
    return start + explainStep(step, prior) + '。';
  }
  const variation = continuation(best, last, '可走', nextResult) +
    (reply ? continuation(reply, best, '可接', finishOf(reply.after)) : '');
  const text = summary + (outlook && outlook !== '初步判断' ? `皮卡鱼判断${outlook}。` : '') + variation;
  return {summary, previous:prior, evaluation:outlook, depth:line.depth, variation, finished:false, text};
}

export function generateCommentary(input: GameInput, line?: PikafishLine): string {
  return explainGame(input, line).text;
}
