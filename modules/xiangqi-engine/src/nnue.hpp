#pragma once
#include "xiangqi.hpp"

namespace xiangqi {

class NnueModel {
public:
    static constexpr int features = 14 * 90 + 1;
    static constexpr int hidden = 128;
    static constexpr int divisor = 64;
    static std::shared_ptr<const NnueModel> load(const std::string& path);

private:
    friend class NnueAccumulator;
    using Row = std::array<std::int16_t, hidden>;
    NnueModel() = default;
    std::array<Row, features> input;
    Row hiddenBias, output;
    std::int32_t outputBias;
};

// Each search worker owns an accumulator and shares the immutable model.
class NnueAccumulator {
public:
    NnueAccumulator(const NnueModel& model, const Position& position);
    // Notify immediately after Position::make / Position::undo, respectively.
    void afterMake(const Position& position, Move move, int captured);
    void afterUndo(const Position& position, Move move, int captured);
    int evaluate(const Position& position) const; // Red's perspective.
    bool operator==(const NnueAccumulator& other) const {
        return &model == &other.model && sums == other.sums;
    }

private:
    template<int direction>
    void update(const Position& position, Move move, int captured);
    const NnueModel& model;
    std::array<std::int32_t, NnueModel::hidden> sums;
};

}
