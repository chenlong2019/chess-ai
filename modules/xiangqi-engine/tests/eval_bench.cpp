#include "nnue.hpp"
#include <algorithm>
#include <chrono>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <stdexcept>

using namespace xiangqi;

namespace {
struct Root {
    Position pos;
    std::vector<Move> moves;
    std::unique_ptr<AttackState> attacks;
    std::optional<NnueAccumulator> nnue;
};

template<class Run>
std::uint64_t measure(const char* mode, std::size_t boards, int rounds, Run run) {
    auto batch = [&] {
        std::uint64_t checksum = 14695981039346656037ull;
        run([&](int score) { checksum = (checksum ^ std::uint32_t(score)) * 1099511628211ull; });
        return checksum;
    };
    const auto expected = batch(); // Warm up geometry tables, accumulator frames and caches.
    std::vector<double> samples;
    double total = 0;
    for (int i = 0; i < rounds; ++i) {
        const auto start = std::chrono::steady_clock::now();
        const auto checksum = batch();
        const auto elapsed = std::chrono::steady_clock::now() - start;
        if (checksum != expected) throw std::runtime_error("scores changed between repetitions");
        const double ns = std::chrono::duration<double, std::nano>(elapsed).count();
        total += ns;
        samples.push_back(ns / boards);
    }
    std::sort(samples.begin(), samples.end());
    const auto median = (samples[(samples.size()-1)/2] + samples[samples.size()/2]) / 2;
    std::cout << mode << " calls " << std::uint64_t(boards) * rounds
              << " mean_ns " << total / (double(boards) * rounds)
              << " batch_median_ns_per_eval " << median
              << " batch_p95_ns_per_eval " << samples[samples.size() - 1 - samples.size()/20]
              << " checksum " << std::hex << expected << std::dec << '\n';
    return expected;
}
}

int main(int argc, char** argv) {
    try {
        if (argc != 3 && argc != 4)
            throw std::invalid_argument("usage: eval-bench js-positions.tsv rounds [model.nnue]");
        std::size_t parsed;
        const int rounds = std::stoi(argv[2], &parsed);
        if (argv[2][parsed] != '\0' || rounds < 1)
            throw std::invalid_argument("rounds must be a positive integer");
        const auto model = argc == 4 ? NnueModel::load(argv[3]) : nullptr;
        std::ifstream corpus(argv[1]);
        if (!corpus) throw std::runtime_error("cannot open input corpus");
        std::vector<Root> roots;
        std::vector<Position> boards;
        std::string line;
        while (std::getline(corpus, line)) {
            std::istringstream row(line);
            std::string id, board;
            int turn;
            if (!(row >> id >> board >> turn)) throw std::runtime_error("invalid position row");
            Root root{Position::parse(board, turn), {}, {}, {}};
            root.moves = root.pos.legal();
            root.attacks = std::make_unique<AttackState>(root.pos);
            if (model) root.nnue.emplace(*model, root.pos);
            boards.push_back(root.pos);
            for (Move move : root.moves) {
                boards.push_back(root.pos);
                boards.back().make(move);
            }
            roots.push_back(std::move(root));
        }
        if (roots.empty()) throw std::runtime_error("empty position corpus");
        std::cout << std::fixed << std::setprecision(2) << "roots " << roots.size()
                  << " boards_per_batch " << boards.size() << " rounds " << rounds << '\n';

        const auto classical = measure("classical_full", boards.size(), rounds, [&](auto score) {
            for (const Position& pos : boards) score(pos.searchScore());
        });
        const auto incremental = measure("classical_make_eval_undo", boards.size(), rounds, [&](auto score) {
            for (auto& root : roots) {
                score(root.attacks->searchScore(root.pos));
                for (Move move : root.moves) {
                    const int captured = root.pos.make(move);
                    root.attacks->markChanged(move);
                    score(root.attacks->searchScore(root.pos));
                    root.pos.undo(move, captured);
                    root.attacks->markChanged(move);
                }
            }
        });
        if (classical != incremental) throw std::runtime_error("incremental classical scores differ");

        if (model) {
            const auto full = measure("nnue_rebuild_eval", boards.size(), rounds, [&](auto score) {
                for (const Position& pos : boards) score(NnueAccumulator(*model, pos).searchScore(pos));
            });
            std::vector<NnueAccumulator> prepared;
            prepared.reserve(boards.size());
            for (const Position& pos : boards) prepared.emplace_back(*model, pos);
            const auto inference = measure("nnue_inference", boards.size(), rounds, [&](auto score) {
                for (std::size_t i = 0; i < boards.size(); ++i) score(prepared[i].searchScore(boards[i]));
            });
            const auto updated = measure("nnue_make_eval_undo", boards.size(), rounds, [&](auto score) {
                for (auto& root : roots) {
                    score(root.nnue->searchScore(root.pos));
                    for (Move move : root.moves) {
                        const int captured = root.pos.make(move);
                        root.nnue->afterMake(root.pos, move, captured);
                        score(root.nnue->searchScore(root.pos));
                        root.pos.undo(move, captured);
                        root.nnue->afterUndo();
                    }
                }
            });
            if (full != inference || full != updated) throw std::runtime_error("NNUE scores differ");
        }
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
