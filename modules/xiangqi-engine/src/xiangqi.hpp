#pragma once
#include <array>
#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

namespace xiangqi {
inline constexpr char initial[] = "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321";
inline constexpr int value[] = {0,900,400,200,150,100000,450,100};
inline int kind(int p) { return p > 7 ? p-7 : p; }
inline int side(int p) { return p > 7; } // 0 red, 1 black
struct Move {
    int from=-1, to=-1;
    bool operator==(Move b) const { return from==b.from && to==b.to; }
    std::string code() const;
};
struct Step { int to, block; };
struct Geometry {
    std::array<std::array<std::vector<Step>,90>,15> steps;
    std::array<std::array<std::vector<int>,4>,90> rays;
    std::uint64_t keys[90][15]{}, turnKey{};
    Geometry();
};
const Geometry& geometry();
struct Position {
    std::array<int,90> cells{};
    std::array<int,2> king{{-1,-1}};
    int turn=0, base=0;
    std::uint64_t hash=0;
    static Position parse(const std::string& board,int turn);
    int make(Move m);
    void undo(Move m,int captured);
    bool check(int color) const;
    std::vector<Move> legal(bool capturesOnly=false);
    void legal(std::vector<Move>& out,bool capturesOnly=false);
    bool hasLegalMove();
    int evaluate() const;
};
std::uint64_t perft(Position& p,int depth);
struct QStats {
    std::uint64_t nodes=0, captureLists=0, captures=0, standPatCuts=0, unusedCaptures=0;
    std::uint64_t captureNs=0, unusedCaptureNs=0, evalCalls=0, evalNs=0;
};
struct Options {
    int depth=32, milliseconds=5000, threads=1;
    std::vector<Move> banned;
    std::vector<std::uint64_t> history;
    const std::atomic<bool>* cancel=nullptr;
    QStats* stats=nullptr; // Optional single-thread diagnostic output.
};
struct Result { Move best; int score=0, depth=0; std::uint64_t nodes=0; int workers=0; };
Result search(const Position& p,const Options& options);
// Replay actual game moves and derive history-dependent bans for the next turn.
struct StepRecord { Position before; Move move; };
std::vector<Move> repetitionBans(Position p,const std::vector<StepRecord>& line);
Options replay(Position& position,const std::vector<Move>& moves,Options options={});
}

