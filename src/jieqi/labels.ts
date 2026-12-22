import { FILES, NO_CAPTURE_LIMIT, type Kind, type Move, type Result, type Side } from '../../modules/jieqi-engine/rules';

export const sideName = { red: '红方', black: '黑方' };
export const glyph: Record<Side, Record<Kind, string>> = {
  red: { king: '帅', advisor: '仕', elephant: '相', horse: '马', rook: '车', cannon: '炮', pawn: '兵' },
  black: { king: '将', advisor: '士', elephant: '象', horse: '马', rook: '车', cannon: '炮', pawn: '卒' },
};

export const resultReason: Record<Result['reason'], string> = {
  mate: '将死', stalemate: '困毙', perpetual: '长将判负', resign: '认输',
  repetition: '三次重复局面', agreement: '双方同意和棋', bareKings: '仅剩将帅', noCapture: `连续 ${NO_CAPTURE_LIMIT} 手未吃子`,
};

export function resultTitle(result: Result) {
  return result.winner ? `${sideName[result.winner]}胜` : '和棋';
}

export function moveFeedback(move: Move, result: Result | null) {
  const label = result?.reason === 'mate' ? '绝杀' : result?.reason === 'stalemate' ? '困毙'
    : !result && move.check ? '将军' : null;
  return { label, kind: move.check ? 'check' : move.captured ? 'capture' : 'move' } as const;
}

export function moveNotation(side: Side, kind: Kind, from: number, to: number) {
  const red = side === 'red';
  const number = (value: number) => red ? '〇一二三四五六七八九'[value] : String(value);
  const file = (at: number) => number(red ? FILES - at % FILES : 1 + at % FILES);
  const rows = Math.floor(to / FILES) - Math.floor(from / FILES);
  const direction = rows === 0 ? '平' : (rows > 0) === red ? '退' : '进';
  const target = from % FILES === to % FILES ? number(Math.abs(rows)) : file(to);
  return `${glyph[side][kind]}${file(from)}${direction}${target}`;
}

export function moveLabel(move: Move) {
  const { side, kind, from, to, revealed, captured } = move;
  const notation = moveNotation(side, kind, from, to);
  const reveal = revealed ? `揭${glyph[side][revealed]}` : '';
  const take = !captured ? '' : captured.kind === 'hidden' ? '吃暗子'
    : `吃${captured.wasHidden ? '暗' : ''}${glyph[captured.side][captured.kind]}`;
  return [notation, reveal, take, move.check && '将军'].filter(Boolean).join(' · ');
}
