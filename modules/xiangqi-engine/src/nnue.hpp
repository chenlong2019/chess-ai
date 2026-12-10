#pragma once
#include "xiangqi.hpp"
#include <utility>

namespace xiangqi {

class NnueModel {
public:
    static constexpr int features = 14 * 90 + 1;
    static constexpr int kingFeatures = 2 * 3 * 4 * 90;
    static constexpr int hidden = 128;
    static constexpr int divisor = 64;
    static std::shared_ptr<const NnueModel> load(const std::string& path);

private:
    friend class NnueAccumulator;
    using Row = std::array<std::int16_t, hidden>;
    NnueModel() = default;
    std::array<Row, features> input;
    // XQNNUE2 only. Fold both king-conditioned rook/cannon rows into their
    // piece-square row once, retaining the full sum of three signed int16s.
    using WideRow = std::array<std::int32_t, hidden>;
    std::vector<WideRow> foldedInput;
    Row hiddenBias, output;
    std::int32_t outputBias;
};

// Each search worker owns an accumulator and shares the immutable model.
class NnueAccumulator {
public:
    NnueAccumulator(const NnueModel& model, const Position& position);
    // Record the edge after make. Undo simply restores the parent frame.
    void afterMake(const Position& position, Move move, int captured);
    void afterUndo();
    int evaluate(const Position& position) const; // Red's perspective.
    bool operator==(const NnueAccumulator& other) const {
        return &model == &other.model && values() == other.values();
    }

private:
    using Sums = std::array<std::int32_t, NnueModel::hidden>;
    struct Frame {
        int source, destination, captured;
        mutable Sums sums;
    };
    const Sums& values() const;
    const NnueModel& model;
    std::vector<Frame> frames;
    struct KingFrame {
        int buckets;
        std::vector<std::pair<int, int>> rebucket; // Old and new rows of surviving rooks/cannons.
    };
    std::vector<KingFrame> kingFrames; // Empty for XQNNUE1.
    std::size_t ply = 0;
    mutable std::size_t computed = 0; // All frames up to this ply have valid sums.
};

}
