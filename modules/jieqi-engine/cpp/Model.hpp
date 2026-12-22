#pragma once
#include "Jieqi.hpp"
#include <array>
#include <cstdint>
#include <vector>

namespace jieqi {
constexpr int Files = 9, Squares = 90, Win = 100000, MaxDepth = 16, MaxExtraPlies = 3;
enum Kind : std::uint8_t { Rook, Horse, Elephant, Advisor, Cannon, Pawn, King, Empty };
enum Result : std::uint8_t { Playing, RedWins, BlackWins, Draw };
constexpr int Material[] = {900, 400, 200, 200, 500, 100, 0};
struct Piece {
  Kind kind = Empty; // Hidden pieces retain only the movement of their starting square.
  bool red = false;
  bool hidden = false;
  explicit operator bool() const { return kind != Empty; }
};
using Board = std::array<Piece, Squares>;
struct Position {
  Board board{};
  bool red = true, check = false;
  int quiet = 0;
  Result result = Playing;
};
struct History {
  std::vector<std::string> keys;
  // checks[i] describes the move from keys[i] to keys[i+1].
  struct Turn { bool red, check; };
  std::vector<Turn> checks;
};
// An immutable link to the reversible prefix. A recursive frame owns its new
// node, with no repeated copying of the old path. Repetition compares all 91
// bytes exactly. Only the transposition table uses the incremental hash.
using BoardKey = std::array<char, Squares + 1>;
struct Path {
  BoardKey key{};
  const Path* parent = nullptr;
  std::uint64_t hash = 0;
  bool red = false, check = false, generated = false;
  void link(const Path* previous, bool mover, bool checking);
};
std::vector<Path> buildPath(const History&);
struct Move {
  int from = -1, to = -1;
  explicit operator bool() const { return from >= 0; }
};
using Counts = std::array<int, 6>;
struct Input {
  Position position;
  History history;
  Counts own{}, enemy{}, enemyPublic{};
  int timeMs = 1000, depth = MaxDepth;
};
struct Features {
  double fixed = 0, own = 0, enemy = 0;
  double value(double ownMean, double enemyMean) const { return fixed + own * ownMean - enemy * enemyMean; }
};
struct Branch {
  Kind revealed;
  double probability;
  bool check;
  double score;
  Move reply{};
};
struct Candidate {
  Move move;
  std::vector<Branch> branches;
  double score = 0;
  int depth = 0;
};
struct Analysis {
  Move best;
  double score = 0, elapsedMs = 0;
  int depth = 0, fullDepth = 0;
  std::uint64_t nodes = 0, ttHits = 0, cutoffs = 0, chanceCuts = 0, tacticalNodes = 0;
  bool complete = false;
  std::vector<Candidate> candidates;
};
bool reaches(const Board&, Piece, int from, int to);
const std::vector<int>& steps(Piece, int from);
std::vector<Move> openMoves(const Position&, bool capturesOnly);
std::vector<Move> orderedMoves(const Position&, double hiddenValue, bool capturesOnly = false);
bool givesCheck(const Position&, Move);
bool hasMateThreat(const Position&);
Position advance(const Position&, const Path&, Move, Kind revealed, Path* next);
Features evaluate(const Position&, bool red, int ply);
int evaluateOpen(const Position&, bool red, int ply);
Analysis search(const Input&, const Cancelled&);
}  // namespace jieqi
