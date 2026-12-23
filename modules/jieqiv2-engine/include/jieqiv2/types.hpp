#pragma once

#include "Model.hpp"  // Shared 9x10 geometry, movement tables and material values from jieqi-engine.
#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace jq2 {
using PieceType = jieqi::Kind;
using Action = jieqi::Move;
using PieceId = std::uint8_t;
using Mask = std::uint8_t;
using Hash = std::uint64_t;
using Inventory = jieqi::Counts;
constexpr int Squares = jieqi::Squares, Pieces = 32, Kinds = 6;
constexpr PieceId None = 255;
constexpr Mask AllKinds = (1 << Kinds) - 1;
constexpr Inventory Stock{2, 2, 2, 2, 2, 5};
constexpr std::array<PieceType, 15> Roles{jieqi::Rook,    jieqi::Horse,    jieqi::Elephant, jieqi::Advisor,
                                          jieqi::Advisor, jieqi::Elephant, jieqi::Horse,    jieqi::Rook,
                                          jieqi::Cannon,  jieqi::Cannon,   jieqi::Pawn,     jieqi::Pawn,
                                          jieqi::Pawn,    jieqi::Pawn,     jieqi::Pawn};
constexpr std::array<int, 15> BlackStarts{0, 1, 2, 3, 5, 6, 7, 8, 19, 25, 27, 29, 31, 33, 35};
constexpr bool OnBoard(int s) { return s >= 0 && s < Squares; }
constexpr bool Same(Action a, Action b) { return a.from == b.from && a.to == b.to; }
constexpr Mask Bit(PieceType k) { return k < jieqi::King ? Mask(1u << k) : 0; }

enum class Color : std::uint8_t { Black, Red };
constexpr bool Red(Color c) { return c == Color::Red; }
constexpr Color Other(Color c) { return Red(c) ? Color::Black : Color::Red; }
constexpr int Start(Color c, int slot) {
  const int b = BlackStarts[slot];
  return Red(c) ? (9 - b / jieqi::Files) * jieqi::Files + b % jieqi::Files : b;
}
constexpr Color Side(PieceId id) { return id < 16 ? Color::Black : Color::Red; }
constexpr PieceId Id(Color c, int slot) { return PieceId((Red(c) ? 16 : 0) + slot); }
constexpr bool General(PieceId id) { return id < Pieces && id % 16 == 15; }
constexpr PieceType Origin(PieceId id) {
  return id >= Pieces ? jieqi::Empty : General(id) ? jieqi::King : Roles[id % 16];
}

struct RuleConfig {
  int quietLimit = 120;  // plies, 240 for 120 complete rounds
  bool announceCheck = true;
  bool unrestrictedAdvisor = true;
  bool elephantCanCross = true;
  bool perpetualLoses = true;
  Hash key() const;
};
enum class Reason : std::uint8_t {
  Playing,
  MissingKing,
  Mate,
  Stalemate,
  Perpetual,
  Repetition,
  BareKings,
  QuietLimit,
  Resign,
  Agreement
};
struct TerminalResult {
  Reason reason = Reason::Playing;
  std::optional<Color> winner;
  explicit operator bool() const { return reason != Reason::Playing; }
};

// IDs identify starting slots, never shuffled faces. A dead unknown still consumes one slot.
struct PieceView {
  int square = -1;
  std::optional<PieceType> visibleType;
  bool alive() const { return OnBoard(square); }
  bool covered() const { return alive() && !visibleType; }
};
using Cells = std::array<PieceId, Squares>;
struct Event {
  Action action;
  PieceId mover = None, captured = None;
  bool revealed = false, capturedHidden = false;
  std::optional<bool> check;
  bool irreversible() const { return revealed || captured != None; }
};
struct Observation {
  RuleConfig config;
  Color viewer = Color::Red, turn = Color::Red;
  std::array<PieceView, Pieces> pieces{};
  Cells board{};
  std::vector<Event> moves;
  int quiet = 0;
  TerminalResult result;
  std::optional<bool> check;
  Observation() { board.fill(None); }
};

// Stable across compilers. The policy's RNG stream must be independent of the deal.
Hash Mix(Hash z);
class Random {
  Hash state;

 public:
  explicit Random(Hash seed) : state(seed) {}
  Hash next() {
    state += 0x9e3779b97f4a7c15ULL;
    return Mix(state);
  }
  Hash below(Hash bound);
};
void ValidateObservation(const Observation&);
Hash ObservationHash(const Observation&);
std::string SerializeObservation(const Observation&);
Observation ParseObservation(const std::string&);
}  // namespace jq2
