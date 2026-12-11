#pragma once
#include "xiangqi.hpp"
#include <optional>
#include <utility>

namespace xiangqi {

class NnueModel {
public:
    static constexpr int features = 14 * 90 + 1;
    static constexpr int kingFeatures = 2 * 3 * 4 * 90;
    static constexpr int hidden = 128;
    static constexpr int divisor = 64;
    static std::shared_ptr<const NnueModel> load(const std::string& path);
    std::uint64_t fingerprint() const { return contentHash; }
    int formatVersion() const { return sparseOutput ? 3 : foldedInput.empty() ? 1 : 2; }

private:
    friend class NnueAccumulator;
    using Row = std::array<std::int16_t, hidden>;
    NnueModel() = default;
    std::uint64_t contentHash;
    std::array<Row, features> input;
    bool narrowSums = false; // Proven safe for every board when the model is loaded.
    // XQNNUE2 only. Fold both king-conditioned rook/cannon rows into their
    // piece-square row once, retaining the full sum of three signed int16s.
    using WideRow = std::array<std::int32_t, hidden>;
    std::vector<WideRow> foldedInput;
    Row hiddenBias;
    struct Output {
        Row weights;
        std::int32_t bias;
    };
    Output output;
    std::optional<Output> sparseOutput; // XQNNUE3: at most three rooks, horses, cannons and pawns combined.
};

// Each search worker owns an accumulator and shares the immutable model.
class NnueAccumulator {
public:
    NnueAccumulator(const NnueModel& model, const Position& position);
    // Record the edge after make. Undo simply restores the parent frame.
    void afterMake(const Position& position, Move move, int captured);
    void afterUndo();
    int evaluate(const Position& position) const; // Raw model score, red's perspective.
    int searchScore(const Position& position) const; // Red's score after material compensation.
    bool operator==(const NnueAccumulator& other) const;

private:
    template<class T> using Sums = std::array<T, NnueModel::hidden>;
    template<class T> struct Frame {
        int source, destination, captured;
        mutable Sums<T> sums;
    };
    template<class T> const Sums<T>& values(const std::vector<Frame<T>>& frames) const;
    const NnueModel& model;
    std::vector<Frame<std::int16_t>> narrowFrames;
    std::vector<Frame<std::int32_t>> wideFrames;
    struct KingFrame {
        int buckets;
        std::vector<std::pair<int, int>> rebucket; // Old and new rows of surviving rooks/cannons.
    };
    std::vector<KingFrame> kingFrames; // Empty for XQNNUE1.
    std::size_t ply = 0;
    mutable std::size_t computed = 0; // All frames up to this ply have valid sums.
};

}
