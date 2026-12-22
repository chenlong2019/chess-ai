#include "Model.hpp"
#include <algorithm>
#include <cmath>
#include <string_view>

namespace jieqi {
namespace {
int file(int at) { return at % Files; }
int rank(int at) { return at / Files; }
int intervening(const Board& board, int from, int to) {
  const int delta = (to > from ? 1 : -1) * (file(from) == file(to) ? Files : 1);
  int count = 0;
  for (int i = from + delta; i != to; i += delta) if (board[i]) ++count;
  return count;
}

int kingAt(const Board& board, bool red) {
  const int start = (red ? 7 : 0) * Files + 3;
  for (int base = start; base <= start + 2 * Files; base += Files) {
    for (int i = base; i < base + 3; ++i) if (board[i].kind == King && board[i].red == red) return i;
  }
  // The protocol also accepts synthetic test positions outside the palace.
  for (int i = 0; i < Squares; ++i) if (board[i].kind == King && board[i].red == red) return i;
  return Squares;
}

// Only orthogonals, the two diagonals and horse jumps can attack a king.
// This is a geometric filter. The normal movement rules still check blockers,
// cannon screens, hidden roles and king contact on the actual board.
bool inCheck(const Board& board, bool red, int king) {
  if (king == Squares) return true;
  static const auto sources = [] {
    std::array<std::vector<int>, Squares> table;
    for (int to = 0; to < Squares; ++to) {
      for (int from = 0; from < Squares; ++from) {
        const int dx = std::abs(file(from) - file(to)), dy = std::abs(rank(from) - rank(to));
        if (from != to && (!dx || !dy || (dx <= 2 && dy <= 2))) table[to].push_back(from);
      }
    }
    return table;
  }();
  for (int from : sources[king]) {
    const auto p = board[from];
    if (p && p.red != red && reaches(board, p, from, king)) return true;
  }
  return false;
}

bool legal(Board& board, Piece p, int from, int to, int king, bool testSafety = true) {
  const auto target = board[to];
  if ((target && target.red == p.red) || target.kind == King || !reaches(board, p, from, to)) return false;
  if (!testSafety) return true;
  board[from] = {};
  board[to] = p;
  const bool safe = !inCheck(board, p.red, p.kind == King ? to : king);
  board[from] = p;
  board[to] = target;
  return safe;
}

bool hasMove(Position& pos, int king) {
  for (int i = 0; i < Squares; ++i) {
    const auto p = pos.board[i];
    if (!p || p.red != pos.red) continue;
    for (int to : steps(p, i)) if (legal(pos.board, p, i, to, king)) return true;
  }
  return false;
}

char symbol(Piece p) {
  if (!p) return '.';
  if (p.hidden) return p.red ? 'X' : 'x';
  return (p.red ? "RHEACPK" : "rheacpk")[p.kind];
}

BoardKey keyOf(const Position& pos, const Path& previous, Move move) {
  BoardKey key;
  if (previous.generated) {
    key = previous.key;
    key[move.from + 1] = '.';
    key[move.to + 1] = symbol(pos.board[move.to]);
  } else {
    // A caller-supplied history can be empty or stale. Derive the first
    // searched key from the actual board in either case.
    for (int i = 0; i < Squares; ++i) key[i + 1] = symbol(pos.board[i]);
  }
  key[0] = pos.red ? 'r' : 'b';
  return key;
}

Result repetition(const Path& history, const BoardKey& key, bool red, bool check) {
  int occurrences = 0;
  bool allChecks[2] = {true, true};
  allChecks[red] = check;
  Result result = Playing;
  for (const Path* p = &history; p; p = p->parent) {
    if (p->key == key && ++occurrences >= 2) {
      result = allChecks[0] == allChecks[1] ? Draw : allChecks[1] ? BlackWins : RedWins;
    }
    allChecks[p->red] &= p->check;
  }
  return result;
}
}  // namespace

void Path::link(const Path* previous, bool mover, bool checking) {
  parent = previous;
  red = mover;
  check = checking;
  hash = std::hash<std::string_view>{}(std::string_view(key.data(), key.size()));
  if (previous) {
    hash ^= (previous->hash + 2 * red + check) * 0x9e3779b97f4a7c15ULL;
    hash ^= hash >> 27;
  }
}

std::vector<Path> buildPath(const History& history) {
  std::vector<Path> path(std::max<std::size_t>(1, history.keys.size()));
  for (std::size_t i = 0; i < history.keys.size(); ++i) {
    const auto& text = history.keys[i];
    auto& p = path[i];
    p.key[0] = text.front();
    std::copy(text.end() - Squares, text.end(), p.key.begin() + 1);
    const auto turn = i ? history.checks[i - 1] : History::Turn{};
    p.link(i ? &path[i - 1] : nullptr, turn.red, turn.check);
  }
  return path;
}

// As in rules.ts, callers ensure distinct squares on the board.
bool reaches(const Board& board, Piece p, int from, int to) {
  const int dx = file(to) - file(from), dy = rank(to) - rank(from);
  const int x = std::abs(dx), y = std::abs(dy);
  const bool palace = file(to) >= 3 && file(to) <= 5 && (p.red ? rank(to) >= 7 : rank(to) <= 2);
  switch (p.kind) {
    case King:
      if (!dx && board[to].kind == King) return intervening(board, from, to) == 0;
      return palace && x + y == 1;
    case Advisor: return x == 1 && y == 1 && (!p.hidden || palace);
    case Elephant: return x == 2 && y == 2 && !board[(from + to) / 2] &&
        (!p.hidden || (p.red ? rank(to) >= 5 : rank(to) <= 4));
    case Horse: return x * y == 2 && !board[from + (x == 2 ? dx / 2 : Files * dy / 2)];
    case Rook: return (!x || !y) && intervening(board, from, to) == 0;
    case Cannon: return (!x || !y) && intervening(board, from, to) == (board[to] ? 1 : 0);
    case Pawn: return (!dx && dy == (p.red ? -1 : 1)) ||
        (!dy && x == 1 && (p.red ? rank(from) <= 4 : rank(from) >= 5));
    default: return false;
  }
}

// Cache only empty-board geometry. Blockers and king safety are checked on each position.
const std::vector<int>& steps(Piece p, int from) {
  using Geometry = std::array<std::array<std::vector<int>, Squares>, 28>;
  static const auto table = [] {
    Geometry result;
    const Board empty{};
    for (int index = 0; index < 28; ++index) {
      const Piece piece{static_cast<Kind>(index % 7), (index / 7) % 2 != 0, index >= 14};
      for (int i = 0; i < Squares; ++i) {
        for (int j = 0; j < Squares; ++j) {
          if (i != j && reaches(empty, piece, i, j)) result[index][i].push_back(j);
        }
      }
    }
    return result;
  }();
  const int index = p.kind + (p.red ? 7 : 0) + (p.hidden ? 14 : 0);
  return table[index][from];
}

bool givesCheck(const Position& pos, Move move) {
  auto board = pos.board;
  board[move.to] = board[move.from];
  board[move.from] = {};
  return inCheck(board, !pos.red, kingAt(board, !pos.red));
}

// Probe a visible mate in one by the opponent. This hypothetical pass is
// only for move selection. No history, clock or hidden piece is consumed.
bool hasMateThreat(const Position& pos) {
  Position probe = pos;
  auto& board = probe.board;
  const int king = kingAt(board, pos.red), enemy = kingAt(board, !pos.red);
  for (int from = 0; from < Squares; ++from) {
    const auto p = board[from];
    if (!p || p.hidden || p.red == pos.red) continue;
    for (int to : steps(p, from)) {
      const auto target = board[to];
      if ((target && target.red == p.red) || target.kind == King || !reaches(board, p, from, to)) continue;
      board[from] = {};
      board[to] = p;
      const bool mate = inCheck(board, pos.red, king) && !inCheck(board, p.red, p.kind == King ? to : enemy)
          && !hasMove(probe, king);
      board[to] = target;
      board[from] = p;
      if (mate) return true;
    }
  }
  return false;
}

// On a checked board all evasions need a full safety test. Otherwise a
// non-king move can only uncover a line, add a cannon screen or unblock a
// horse leg / elephant eye. Mark both endpoints of such moves conservatively.
// This fast path is for generated face-up positions, where check is known.
std::vector<Move> openMoves(const Position& pos, bool capturesOnly) {
  if (pos.result != Playing) return {};
  const int king = kingAt(pos.board, pos.red);
  auto board = pos.board;
  std::array<bool, Squares> sensitive{};
  if (king == Squares) return {};
  sensitive[king] = true;
  if (!pos.check) {
    for (int from = 0; from < Squares; ++from) {
      const auto p = board[from];
      if (!p || p.red == pos.red) continue;
      const int dx = file(king) - file(from), dy = rank(king) - rank(from);
      if ((p.kind == Rook || p.kind == Cannon || p.kind == King) && (!dx || !dy)) {
        const int delta = (king > from ? 1 : -1) * (dx ? 1 : Files);
        for (int at = from + delta; at != king; at += delta) sensitive[at] = true;
      } else if (p.kind == Horse && std::abs(dx * dy) == 2) {
        sensitive[from + (std::abs(dx) == 2 ? dx / 2 : Files * dy / 2)] = true;
      } else if (p.kind == Elephant && std::abs(dx) == 2 && std::abs(dy) == 2) {
        sensitive[(from + king) / 2] = true;
      }
    }
  }
  std::vector<Move> moves;
  moves.reserve(capturesOnly ? 8 : 48);
  for (int from = 0; from < Squares; ++from) {
    const auto p = board[from];
    if (!p || p.red != pos.red) continue;
    const bool test = pos.check || sensitive[from];
    for (int to : steps(p, from)) {
      if (capturesOnly && !board[to]) continue;
      if (legal(board, p, from, to, king, test || sensitive[to])) moves.push_back({from, to});
    }
  }
  return moves;
}

std::vector<Move> orderedMoves(const Position& pos, double hiddenValue, bool capturesOnly) {
  std::vector<Move> moves;
  if (pos.result != Playing) return moves;
  const int king = kingAt(pos.board, pos.red);
  auto board = pos.board;
  for (int from = 0; from < Squares; ++from) {
    const auto p = pos.board[from];
    if (!p || p.red != pos.red) continue;
    for (int to : steps(p, from)) {
      if (capturesOnly && !pos.board[to]) continue;
      if (legal(board, p, from, to, king)) moves.push_back({from, to});
    }
  }
  auto priority = [&](Move m) {
    const auto target = pos.board[m.to];
    const double gain = !target ? 0 : target.hidden ? hiddenValue : Material[target.kind];
    return gain + (pos.board[m.from].hidden ? 10 : 0) - std::abs(file(m.to) - 4);
  };
  // Generation order is already ascending by from and to, the same tie-break as TypeScript.
  std::stable_sort(moves.begin(), moves.end(), [&](Move a, Move b) { return priority(a) > priority(b); });
  return moves;
}

Position advance(const Position& prev, const Path& history, Move move, Kind revealed, Path* next) {
  Position pos = prev;
  auto& board = pos.board;
  const bool capture = static_cast<bool>(board[move.to]);
  board[move.to] = revealed == Empty ? board[move.from] : Piece{revealed, prev.red, false};
  board[move.from] = {};
  pos.red = !prev.red;
  pos.quiet = capture ? 0 : prev.quiet + 1;
  const int king = kingAt(board, pos.red);
  pos.check = inCheck(board, pos.red, king);
  if (!hasMove(pos, king)) pos.result = pos.red ? BlackWins : RedWins;
  else if (std::none_of(board.begin(), board.end(), [](Piece p) { return p && p.kind != King; })) pos.result = Draw;
  const bool reversible = !capture && revealed == Empty;
  if (next || (reversible && history.parent)) {
    const auto key = keyOf(pos, history, move);
    if (reversible && pos.result == Playing && history.parent) pos.result = repetition(history, key, prev.red, pos.check);
    if (next) {
      next->key = key;
      next->generated = true;
      next->link(reversible && history.key[0] ? &history : nullptr, prev.red, pos.check);
    }
  }
  if (pos.result == Playing && pos.quiet >= 120) pos.result = Draw;
  return pos;
}
}  // namespace jieqi
