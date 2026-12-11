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

void compareKingChanges(const NnueModel& net) {
    Position pos = Position::parse(
        "000c00000/080000000/0d0000000/000000000/000000000/000000000/000000000/000000060/000000000/10005d000", 0);
    // Red E0xF0 takes a cannon, black D9-E9 changes file. Both kings then
    // move up their current file. Evaluate the deferred path only at its leaf.
    const Move moves[] = {{85, 86}, {3, 4}, {86, 77}, {4, 13}};
    NnueAccumulator incremental(net, pos), deferred(net, pos);
    std::vector<int> captures;
    for (Move move : moves) {
        const auto legal = pos.legal();
        if (std::find(legal.begin(), legal.end(), move) == legal.end())
            throw std::runtime_error("invalid king-change fixture");
        const int captured = pos.make(move);
        captures.push_back(captured);
        incremental.afterMake(pos, move, captured);
        deferred.afterMake(pos, move, captured);
        compare(incremental, net, pos);
    }
    compare(deferred, net, pos);
    if (captures.front() != 13) throw std::runtime_error("expected a captured black cannon");
    for (int i = 3; i >= 0; --i) {
        pos.undo(moves[i], captures[i]);
        incremental.afterUndo();
        deferred.afterUndo();
        compare(incremental, net, pos);
        compare(deferred, net, pos);
    }
}

void compareSparseCapture(const NnueModel& net) {
    Position pos = Position::parse(
        "000c00000/080000000/000000000/000000000/000000000/000000000/000000000/000000060/000000000/10005d000", 0);
    NnueAccumulator incremental(net, pos);
    const int parentScore = incremental.evaluate(pos);
    const Move move{85,86}; // Red king captures the black cannon, leaving three attackers.
    const auto legal = pos.legal();
    if (pos.attackingPieces != 4 || std::find(legal.begin(), legal.end(), move) == legal.end())
        throw std::runtime_error("invalid sparse-capture fixture");
    const int captured = pos.make(move);
    incremental.afterMake(pos, move, captured);
    if (pos.attackingPieces != 3) throw std::runtime_error("capture missed sparse transition");
    compare(incremental, net, pos);
    pos.undo(move, captured);
    incremental.afterUndo();
    if (pos.attackingPieces != 4 || incremental.evaluate(pos) != parentScore)
        throw std::runtime_error("undo missed sparse transition");
}
}

int main(int argc, char** argv) {
    try {
        if (argc != 2) throw std::invalid_argument("expected model file");
        const auto net = NnueModel::load(argv[1]);
        compareKingChanges(*net);
        compareSparseCapture(*net);
        std::mt19937 rng(42);
        int plies = 0, captures = 0;
        std::array<int, 2> kingMoves{};
        std::array<int, 2> kingFileChanges{};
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
                    ++plies;
                    if (kind(pos.cells[move.from]) == 5) {
                        ++kingMoves[pos.turn];
                        kingFileChanges[pos.turn] += move.from % 9 != move.to % 9;
                    }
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
        if (captures == 0 || kingFileChanges[0] == 0 || kingFileChanges[1] == 0)
            throw std::runtime_error("missing capture or king move coverage");
        std::cout << "random plies " << plies << ", captures " << captures << ", king moves "
                  << kingMoves[0] << "/" << kingMoves[1] << ", king file changes "
                  << kingFileChanges[0] << "/" << kingFileChanges[1] << '\n';
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
