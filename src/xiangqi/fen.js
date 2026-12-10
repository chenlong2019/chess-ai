export const fenPieces = '0RNBAKCPrnbakcp';

/**
 * @param {string} board
 * @param {'red' | 'black'} side
 * @param {number} round
 * @param {number} quietPlies
 */
export function writeFen(board, side, round, quietPlies = 0) {
  if (!/^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/.test(board)) throw Error('起始棋盘格式无效');
  const rows = board.split('/').map(row => Array.from(row, ch => fenPieces[parseInt(ch, 16)]).join('')
    .replace(/0+/g, zeros => String(zeros.length)));
  return `${rows.join('/')} ${side === 'red' ? 'w' : 'b'} - - ${quietPlies} ${round}`;
}
