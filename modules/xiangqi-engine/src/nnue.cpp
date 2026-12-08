#include "nnue.hpp"
#include <algorithm>
#include <array>
#include <fstream>
#include <stdexcept>
#include <vector>

namespace xiangqi {
namespace {
constexpr std::array<unsigned char, 8> magic{'X', 'Q', 'N', 'N', 'U', 'E', '1', 0};
constexpr int turnFeature = NnueModel::features - 1;

int pieceFeature(int piece, int square) { return (piece - 1) * 90 + square; }

std::uint32_t readLittle(const unsigned char*& cursor, int bytes) {
    std::uint32_t bits = 0;
    for (int i = 0; i < bytes; ++i) bits |= std::uint32_t(*cursor++) << (8 * i);
    return bits;
}

std::int32_t readSigned(const unsigned char*& cursor, int bytes) {
    const auto bits = readLittle(cursor, bytes);
    const auto sign = std::uint32_t{1} << (8 * bytes - 1);
    return static_cast<std::int32_t>(std::int64_t(bits ^ sign) - sign);
}
}

std::shared_ptr<const NnueModel> NnueModel::load(const std::string& path) {
    constexpr std::size_t byteCount = magic.size() + 3 * 4 + (features + 2) * hidden * 2 + 4;
    std::ifstream file(path, std::ios::binary | std::ios::ate);
    if (!file) throw std::invalid_argument("cannot open NNUE model: " + path);
    if (file.tellg() != static_cast<std::streamoff>(byteCount))
        throw std::invalid_argument("incorrect NNUE model length");
    std::vector<unsigned char> bytes(byteCount);
    file.seekg(0);
    if (!file.read(reinterpret_cast<char*>(bytes.data()), byteCount))
        throw std::invalid_argument("incomplete NNUE model");
    if (!std::equal(magic.begin(), magic.end(), bytes.begin()))
        throw std::invalid_argument("unsupported NNUE model format");
    const unsigned char* cursor = bytes.data() + magic.size();
    if (readLittle(cursor, 4) != features || readLittle(cursor, 4) != hidden ||
        readLittle(cursor, 4) != divisor) throw std::invalid_argument("unsupported NNUE architecture");
    auto net = std::shared_ptr<NnueModel>(new NnueModel);
    auto readRow = [&](Row& row) {
        for (auto& weight : row) weight = static_cast<std::int16_t>(readSigned(cursor, 2));
    };
    for (auto& row : net->input) readRow(row);
    readRow(net->hiddenBias);
    readRow(net->output);
    net->outputBias = readSigned(cursor, 4);
    return net;
}

NnueAccumulator::NnueAccumulator(const NnueModel& network, const Position& position) : model(network) {
    std::copy(model.hiddenBias.begin(), model.hiddenBias.end(), sums.begin());
    auto add = [&](int feature) {
        const auto& row = model.input[feature];
        for (int i = 0; i < NnueModel::hidden; ++i) sums[i] += row[i];
    };
    (position.own[0] | position.own[1]).forEach([&](int square) {
        add(pieceFeature(position.cells[square], square));
    });
    if (position.turn) add(turnFeature);
}

template<int direction>
void NnueAccumulator::update(const Position& position, Move move, int captured) {
    const int moving = position.cells[direction == 1 ? move.to : move.from];
    const auto& from = model.input[pieceFeature(moving, move.from)];
    const auto& to = model.input[pieceFeature(moving, move.to)];
    static constexpr NnueModel::Row empty{};
    const auto& removed = captured ? model.input[pieceFeature(captured, move.to)] : empty;
    const auto& tempo = model.input[turnFeature];
    const int turnSign = position.turn ? 1 : -1;
    for (int i = 0; i < NnueModel::hidden; ++i)
        sums[i] += direction * (to[i] - from[i] - removed[i]) + turnSign * tempo[i];
}

void NnueAccumulator::afterMake(const Position& position, Move move, int captured) {
    update<1>(position, move, captured);
}

void NnueAccumulator::afterUndo(const Position& position, Move move, int captured) {
    update<-1>(position, move, captured);
}

int NnueAccumulator::evaluate(const Position& position) const {
    // 128 * 127 * 32768 fits in int32; the file's int32 output bias can require a wider sum.
    std::int32_t dot = 0;
    for (int i = 0; i < NnueModel::hidden; ++i)
        dot += std::clamp<std::int32_t>(sums[i], 0, 127) * model.output[i];
    const auto correction = (std::int64_t(dot) + model.outputBias) / NnueModel::divisor;
    return position.base + static_cast<int>(std::clamp<std::int64_t>(correction, -4000, 4000));
}

}
