#include "nnue.hpp"
#include <algorithm>
#include <iostream>
#include <random>
#include <stdexcept>

using namespace xiangqi;

namespace {
void compare(const NnueAccumulator& incremental, const NnueModel& net, const Position& pos) {
    NnueAccumulator fresh(net, pos);
    if (!(incremental == fresh) || incremental.evaluate(pos) != fresh.evaluate(pos))
        throw std::runtime_error("incremental NNUE differs from full rebuild");
}
}

int main(int argc, char** argv) {
    try {
        if (argc != 2) throw std::invalid_argument("expected model file");
        const auto net = NnueModel::load(argv[1]);
        std::mt19937 rng(42);
        int captures = 0;
        std::array<int, 2> kingMoves{};
        for (int turn : {0, 1}) {
            Position pos = Position::parse(initial, turn);
            const Position root = pos;
            NnueAccumulator accumulator(*net, pos);
            NnueAccumulator deferred(*net, pos);
            for (int game = 0; game < 40; ++game) {
                std::vector<std::pair<Move, int>> line;
                for (int ply = 0; ply < 70; ++ply) {
                    const auto moves = pos.legal();
                    if (moves.empty()) break;
                    const Move move = moves[rng() % moves.size()];
                    kingMoves[pos.turn] += kind(pos.cells[move.from]) == 5;
                    const int captured = pos.make(move);
                    accumulator.afterMake(pos, move, captured);
                    deferred.afterMake(pos, move, captured);
                    captures += captured != 0;
                    line.emplace_back(move, captured);
                    compare(accumulator, *net, pos);
                    if (ply % 13 == 0) compare(deferred, *net, pos);
                }
                for (auto it = line.rbegin(); it != line.rend(); ++it) {
                    const auto [move, captured] = *it;
                    pos.undo(move, captured);
                    accumulator.afterUndo();
                    deferred.afterUndo();
                    compare(accumulator, *net, pos);
                    if (rng() % 5 == 0) {
                        // Reuse a ply that may hold stale sums from its sibling.
                        const auto siblings = pos.legal();
                        const Move sibling = siblings[rng() % siblings.size()];
                        const int taken = pos.make(sibling);
                        deferred.afterMake(pos, sibling, taken);
                        compare(deferred, *net, pos);
                        pos.undo(sibling, taken);
                        deferred.afterUndo();
                    }
                }
                if (pos.cells != root.cells || pos.turn != root.turn || pos.hash != root.hash)
                    throw std::runtime_error("NNUE walk changed caller's board");
                compare(deferred, *net, pos);
            }
        }
        if (captures == 0 || kingMoves[0] == 0 || kingMoves[1] == 0)
            throw std::runtime_error("missing capture or king move coverage");
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
