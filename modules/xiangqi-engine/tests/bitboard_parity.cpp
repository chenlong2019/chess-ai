#include "xiangqi.hpp"
#include "square_values.hpp"
#include <algorithm>
#include <array>
#include <cstdlib>
#include <iostream>
#include <iterator>
#include <random>
#include <stdexcept>
#include <vector>

using namespace xiangqi;
namespace {
using Cells = decltype(Position::cells);

std::string placement(const Cells& cells) {
    std::string result;
    for (int s = 0; s < 90; ++s) {
        if (s && s % 9 == 0) result += '/';
        result += "0123456789abcde"[cells[s]];
    }
    return result;
}

void expect(bool ok, const Position& p, const char* message) {
    if (!ok) throw std::runtime_error(placement(p.cells) + " turn=" + std::to_string(p.turn) + " " + message);
}

// Scalar oracle. It only shares the immutable geometry which defines the order of
// rays and short steps. All occupancy, attacks and king safety use mailbox cells.
int blockers(const Cells& cells, int from, int to) {
    if (from == to) return -1;
    int stride;
    if (from / 9 == to / 9) stride = from < to ? 1 : -1;
    else if (from % 9 == to % 9) stride = from < to ? 9 : -9;
    else return -1;
    int count = 0;
    for (int s = from + stride; s != to; s += stride) count += cells[s] != 0;
    return count;
}

bool canReach(const Cells& cells, int from, int to, bool flyingGeneral) {
    const int piece = cells[from], k = kind(piece);
    if (k == 1 || k == 6) return blockers(cells, from, to) == (k == 6 && cells[to] != 0);
    if (k == 5 && flyingGeneral && from % 9 == to % 9 && blockers(cells, from, to) == 0) return true;
    for (Step step : geometry().steps[piece][from])
        if (step.to == to && (step.block < 0 || !cells[step.block])) return true;
    return false;
}

bool attacked(const Cells& cells, int to, int enemy, bool flyingGeneral) {
    for (int s = 0; s < 90; ++s)
        if (s != to && cells[s] && side(cells[s]) == enemy && canReach(cells, s, to, flyingGeneral))
            return true;
    return false;
}

std::vector<Move> referenceMoves(const Position& p) {
    std::vector<Move> moves;
    for (int from = 0; from < 90; ++from) {
        const int piece = p.cells[from];
        if (!piece || side(piece) != p.turn) continue;
        auto tryMove = [&](int to) {
            const int target = p.cells[to];
            if (target && (side(target) == p.turn || kind(target) == 5)) return;
            if (!canReach(p.cells, from, to, false)) return;
            auto after = p.cells;
            after[from] = 0;
            after[to] = piece;
            const int kingSquare = kind(piece) == 5 ? to : p.king[p.turn];
            if (!attacked(after, kingSquare, 1-p.turn, true)) moves.push_back({from, to});
        };
        if (kind(piece) == 1 || kind(piece) == 6) {
            for (const auto& ray : geometry().rays[from]) for (int to : ray) tryMove(to);
        } else {
            for (Step step : geometry().steps[piece][from]) tryMove(step.to);
        }
    }
    return moves;
}

// Reconstruct every representation from the expected mailbox, independently of parse/make/undo.
void checkState(const Position& p, const Cells& expected, int turn) {
    expect(p.cells == expected && p.turn == turn, p, "mailbox or turn");
    std::array<std::array<std::uint64_t, 2>, 15> pieces{};
    std::array<std::array<std::uint64_t, 2>, 2> own{};
    std::array<unsigned, 10> ranks{};
    std::array<unsigned, 9> files{};
    std::array<int, 2> kings{-1, -1};
    std::uint64_t hash = turn ? 0 : geometry().turnKey;
    int material = 0, attackers = 0;
    for (int s = 0; s < 90; ++s) {
        const int piece = expected[s];
        if (!piece) continue;
        const auto bit = std::uint64_t{1} << (s % 64);
        pieces[piece][s / 64] |= bit;
        own[side(piece)][s / 64] |= bit;
        ranks[s / 9] |= 1u << (s % 9);
        files[s % 9] |= 1u << (s / 9);
        hash ^= geometry().keys[s][piece];
        material += (side(piece) ? -1 : 1) * squareValue[piece][s];
        attackers += attackingPiece(piece);
        if (kind(piece) == 5) kings[side(piece)] = s;
    }
    expect(p.hash == hash && p.attackingPieces == attackers && p.base == material && p.king == kings, p, "incremental position fields");
    for (int i = 0; i < 15; ++i)
        expect(p.pieces[i].lo == pieces[i][0] && p.pieces[i].hi == pieces[i][1], p, "piece bitboard");
    for (int i = 0; i < 2; ++i)
        expect(p.own[i].lo == own[i][0] && p.own[i].hi == own[i][1], p, "side bitboard");
    expect(std::equal(ranks.begin(), ranks.end(), std::begin(p.ranks)), p, "rank occupancy");
    expect(std::equal(files.begin(), files.end(), std::begin(p.files)), p, "file occupancy");
}

struct Totals { int positions = 0, moves = 0, captures = 0; };

std::vector<Move> exercise(Position& p, Totals& totals) {
    const auto original = p.cells;
    const int turn = p.turn;
    checkState(p, original, turn);
    for (int color = 0; color < 2; ++color)
        expect(p.check(color) == attacked(original, p.king[color], 1-color, true), p, "check detection");
    const auto expected = referenceMoves(p);
    expect(p.legal() == expected, p, "legal moves or order");
    std::array<Bitboard,90> destinations{};
    for (Move m : expected) destinations[m.from].set(m.to);
    for (int from = 0; from < 90; ++from) if (original[from]) {
        for (int to = 0; to < 90; ++to)
            expect(p.isLegal({from,to}) == destinations[from].has(to), p, "single hash move legality");
    }
    expect(!p.isLegal({}) && !p.isLegal({p.king[turn],90}), p, "out-of-range hash move");
    expect(p.hasLegalMove() == !expected.empty(), p, "early-exit legal witness");
    expect(p.hasLegalMove(p.check(turn)) == !expected.empty(), p, "legal witness with known check status");
    expect(p.firstLegalMove(p.check(turn)) == (expected.empty() ? Move{} : expected.front()), p, "first legal witness or no move");
    std::vector<Move> captures;
    for (Move m : expected) {
        auto after = original;
        if (original[m.to]) {
            captures.push_back(m);
            after[m.from] = 0;
            expect(p.captureTargetDefended(m) == attacked(after, m.to, 1-turn, false), p, "capture defender after vacating origin");
        }
        after[m.to] = original[m.from];
        after[m.from] = 0;
        const int captured = p.make(m);
        expect(captured == original[m.to], p, "captured piece");
        checkState(p, after, 1-turn);
        p.undo(m, captured);
        checkState(p, original, turn);
    }
    expect(p.legal(true) == captures, p, "capture list or order");
    const bool inCheck = p.check(turn);
    for (int to = 0; to < 90; ++to) if (original[to] && side(original[to]) != turn) {
        std::vector<Move> subset, targeted;
        for (Move m : captures) if (m.to == to) subset.push_back(m);
        p.legalCapturesTo(targeted, to);
        expect(targeted == subset, p, "targeted capture list or order");
        expect(p.hasLegalCaptureTo(to, inCheck) == !subset.empty(), p, "legal capture witness");
    }
    checkState(p, original, turn);
    ++totals.positions;
    totals.moves += static_cast<int>(expected.size());
    totals.captures += static_cast<int>(captures.size());
    return expected;
}

void walk(const char* board, int turn, int depth, std::mt19937& rng, Totals& totals) {
    auto pos = Position::parse(board, turn);
    struct Frame { Cells before; int turn; Move move; int captured; };
    std::vector<Frame> stack;
    for (int ply = 0; ply < depth; ++ply) {
        const auto moves = exercise(pos, totals);
        if (moves.empty()) break;
        const Move m = moves[rng() % moves.size()];
        stack.push_back({pos.cells, pos.turn, m, pos.cells[m.to]});
        pos.make(m);
    }
    while (!stack.empty()) {
        const auto& frame = stack.back();
        pos.undo(frame.move, frame.captured);
        checkState(pos, frame.before, frame.turn);
        stack.pop_back();
    }
}
}

int main() {
    try {
        const char* fixtures[] = {
            initial,
            // Flying generals, a pinned rook, horse legs and elephant eyes.
            "0000c0000/000000000/000000000/000000000/000010000/000000000/002000000/300000000/009100000/000050000",
            // Quiet interposition creates a cannon screen. Horizontal/vertical screens with mixed colors.
            "000c00000/000000000/000000000/0000d0000/000000000/0000e0000/000000000/001000000/060800de0/d00050000",
            // Two separated ranges, same-file occupancy, boundary between squares 63 and 64.
            "0000c0000/000000000/000000000/000000000/000000000/000000000/800000001/2d7000060/000000000/000500000",
            // Stalemate with black to move and a checkmate with both escape ranks covered.
            "000c00000/100000000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000050000",
            "1000c0000/010000000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",
            // Horse versus advisor, plus river-crossed pawns at opposite board edges.
            "000bc0000/000000000/000000000/000000000/000000000/000000000/000000000/002000000/000000000/000500000",
            "000c00000/000000007/000000000/000000000/700000000/00000000e/000000000/000000000/e00000000/000050000"
        };
        std::mt19937 rng(0xac139045);
        Totals totals;
        for (const char* board : fixtures)
            for (int turn : {0, 1}) walk(board, turn, 32, rng, totals);
        for (int game = 0; game < 32; ++game) walk(initial, game % 2, 100, rng, totals);
        std::cout << totals.positions << " positions, " << totals.moves << " ordered moves/make-undo pairs, "
                  << totals.captures << " defended-capture checks\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
