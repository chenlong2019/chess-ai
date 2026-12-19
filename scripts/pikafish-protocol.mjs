// Project board codes 1..7 are red, 8..14 black. Pikafish PieceToChar is
// " RACPNBK racpnbk", so this maps the project's R N B A K C P order.
const kPieceChar = ['0','R','N','B','A','K','C','P','r','n','b','a','k','c','p'];
const pieceCode = ch => ch >= '0' && ch <= '9' ? +ch : ch >= 'a' && ch <= 'e' ? 10 + ch.charCodeAt(0) - 97 : -1;

/** Hex 10x9 board -> UCCI FEN. Input rows already run from FEN rank 9 to 0. */
function ucciFen(board, black, quietPlies) {
  if (typeof board !== 'string' || board.length !== 99) throw Error('棋盘必须是 10×9 的十六进制编码');
  const ranks = [];
  for (let fy = 0; fy < 10; fy++) {
    let rank = '', empty = 0;
    for (let fx = 0; fx < 9; fx++) {
      const code = pieceCode(board[fy * 10 + fx]);
      if (code < 0 || code > 14) throw Error('棋子编码无效');
      if (code === 0) { empty++; continue; }
      if (empty) { rank += empty; empty = 0; }
      rank += kPieceChar[code];
    }
    if (empty) rank += empty;
    ranks.push(rank);
  }
  // Pikafish counts 120 half-moves before the rule draw, the project 60.
  const rule60 = Math.min(119, Math.max(0, Number(quietPlies) || 0) * 2);
  return `${ranks.join('/')} ${black ? 'b' : 'w'} - - ${rule60} 1`;
}

/** UCCI "e2c0" -> project "fxfytxty" (row 0 is FEN rank 9). */
function projectMove(uci) {
  if (!/^[a-i][0-9][a-i][0-9]$/.test(uci)) return null;
  const fx = uci.charCodeAt(0) - 97, r1 = +uci[1];
  const tx = uci.charCodeAt(2) - 97, r2 = +uci[3];
  return `${fx}${9 - r1}${tx}${9 - r2}`;
}

/** Project "fxfytxty" -> UCCI "e2c0" (row 0 is FEN rank 9). */
function ucciMove(move) {
  const [fx, fy, tx, ty] = Array.from(move, Number);
  return String.fromCharCode(97 + fx) + (9 - fy) + String.fromCharCode(97 + tx) + (9 - ty);
}

/** UCI score cp / mate -> the native bridge's score + matePlies convention. */
function parseScore(tokens, at) {
  const kind = tokens[at], value = Number(tokens[at + 1]);
  if (!Number.isFinite(value)) return null;
  if (kind === 'cp') return {score: value};
  if (kind === 'mate') {
    // uci.cpp: m = (plies > 0 ? plies + 1 : plies) / 2
    const plies = value > 0 ? 2 * value - 1 : 2 * value;
    return {score: plies > 0 ? 100000 : -100000, matePlies: Math.abs(plies)};
  }
  return null;
}

export { ucciFen, projectMove, ucciMove, parseScore };
