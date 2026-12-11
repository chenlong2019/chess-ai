#include "nnue.hpp"
#include "eval_fingerprint.hpp"
#include <algorithm>
#include <array>
#include <cstdlib>
#include <fstream>
#include <limits>
#include <stdexcept>
#include <type_traits>
#include <vector>

#if defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#define XIANGQI_NNUE_SSE2 1
#elif defined(__ARM_NEON) || defined(__ARM_NEON__)
#include <arm_neon.h>
#define XIANGQI_NNUE_NEON 1
#endif

namespace xiangqi {
namespace {
constexpr std::array<unsigned char, 8> magicV1{'X', 'Q', 'N', 'N', 'U', 'E', '1', 0};
constexpr std::array<unsigned char, 8> magicV2{'X', 'Q', 'N', 'N', 'U', 'E', '2', 0};
constexpr std::array<unsigned char, 8> magicV3{'X', 'Q', 'N', 'N', 'U', 'E', '3', 0};
constexpr int turnFeature = NnueModel::features - 1;
constexpr int relatedRows = 4 * 90;
constexpr int bucketCount = 4; // D/E/F and an absent general.
constexpr int relatedPieces[] = {1, 6, 8, 13}; // Red rook, red cannon, black rook, black cannon.
constexpr int relatedType[] = {-1, 0,-1,-1,-1,-1, 1,-1, 2,-1,-1,-1,-1, 3,-1};

int pieceFeature(int piece, int square) { return (piece - 1) * 90 + square; }

int kingBucket(const Position& position, int color) {
    const int square = position.king[color];
    if (square < 0 || position.cells[square] != 5 + 7 * color) return 3;
    const int file = square % 9, rank = square / 9;
    if (file < 3 || file > 5 || (color == 0 ? rank < 7 : rank > 2)) return 3;
    return file - 3;
}

int kingBuckets(const Position& position) {
    return kingBucket(position, 0) * bucketCount + kingBucket(position, 1);
}

int foldedFeature(int buckets, int piece, int square) {
    const int type = relatedType[piece];
    if (type < 0) return pieceFeature(piece, square);
    return NnueModel::features + buckets * relatedRows + type * 90 + square;
}

constexpr std::size_t modelBytes(int featureCount) {
    return magicV1.size() + 3 * 4 + (featureCount + 2) * NnueModel::hidden * 2 + 4;
}
constexpr std::size_t outputBytes = NnueModel::hidden * 2 + 4;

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
    std::ifstream file(path, std::ios::binary | std::ios::ate);
    if (!file) throw std::invalid_argument("cannot open NNUE model: " + path);
    const auto length = file.tellg();
    const bool kingConditioned = length == static_cast<std::streamoff>(modelBytes(features + kingFeatures));
    const bool sparseHead = length == static_cast<std::streamoff>(modelBytes(features) + outputBytes);
    const int featureCount = features + (kingConditioned ? kingFeatures : 0);
    const auto byteCount = modelBytes(featureCount) + (sparseHead ? outputBytes : 0);
    if (length != static_cast<std::streamoff>(byteCount))
        throw std::invalid_argument("incorrect NNUE model length");
    std::vector<unsigned char> bytes(byteCount);
    file.seekg(0);
    if (!file.read(reinterpret_cast<char*>(bytes.data()), byteCount))
        throw std::invalid_argument("incomplete NNUE model");
    const auto& magic = sparseHead ? magicV3 : (kingConditioned ? magicV2 : magicV1);
    if (!std::equal(magic.begin(), magic.end(), bytes.begin()))
        throw std::invalid_argument("unsupported NNUE model format");
    const unsigned char* cursor = bytes.data() + magic.size();
    if (readLittle(cursor, 4) != static_cast<unsigned>(featureCount) || readLittle(cursor, 4) != hidden ||
        readLittle(cursor, 4) != divisor) throw std::invalid_argument("unsupported NNUE architecture");
    auto net = std::shared_ptr<NnueModel>(new NnueModel);
    net->contentHash = evalFingerprint(bytes.data(), bytes.size());
    auto readRow = [&](Row& row) {
        for (auto& weight : row) weight = static_cast<std::int16_t>(readSigned(cursor, 2));
    };
    for (auto& row : net->input) readRow(row);
    if (kingConditioned) {
        std::vector<Row> relations(kingFeatures);
        for (auto& row : relations) readRow(row);
        net->foldedInput.resize(features + bucketCount * bucketCount * relatedRows);
        for (int f = 0; f < features; ++f)
            std::copy(net->input[f].begin(), net->input[f].end(), net->foldedInput[f].begin());
        for (int red = 0; red < bucketCount; ++red) {
            for (int black = 0; black < bucketCount; ++black) {
                const int buckets = red * bucketCount + black;
                for (int type = 0; type < 4; ++type) {
                    for (int sq = 0; sq < 90; ++sq) {
                        const int f = type * 90 + sq, piece = relatedPieces[type];
                        const auto& base = net->input[pieceFeature(piece, sq)];
                        auto& row = net->foldedInput[foldedFeature(buckets, piece, sq)];
                        for (int i = 0; i < hidden; ++i) {
                            row[i] = base[i];
                            if (red < 3) row[i] += relations[red * relatedRows + f][i];
                            if (black < 3) row[i] += relations[(3 + black) * relatedRows + f][i];
                        }
                    }
                }
            }
        }
    }
    readRow(net->hiddenBias);
    if (!kingConditioned) {
        // At most 90 occupied squares, one bias and one turn row contribute to a lane.
        constexpr int bound = std::numeric_limits<std::int16_t>::max() / (90 + 2);
        auto smallRow = [](const Row& row) {
            return std::all_of(row.begin(), row.end(), [](int w) { return w >= -bound && w <= bound; });
        };
        net->narrowSums = smallRow(net->hiddenBias) && std::all_of(net->input.begin(), net->input.end(), smallRow);
    }
    auto readOutput = [&](NnueModel::Output& head) {
        readRow(head.weights);
        head.bias = readSigned(cursor, 4);
    };
    readOutput(net->output);
    if (sparseHead) readOutput(net->sparseOutput.emplace());
    return net;
}

NnueAccumulator::NnueAccumulator(const NnueModel& network, const Position& position) : model(network) {
    auto initialize = [&](auto& frames, const auto& rows, auto feature) {
        auto& sums = frames.emplace_back().sums;
        std::copy(model.hiddenBias.begin(), model.hiddenBias.end(), sums.begin());
        (position.own[0] | position.own[1]).forEach([&](int sq) {
            const auto& row = rows[feature(position.cells[sq], sq)];
            for (int i = 0; i < NnueModel::hidden; ++i) sums[i] += row[i];
        });
    };
    if (!model.foldedInput.empty()) {
        const int buckets = kingBuckets(position);
        kingFrames.push_back({buckets, {}});
        initialize(wideFrames, model.foldedInput, [buckets](int p, int sq) { return foldedFeature(buckets, p, sq); });
    } else if (model.narrowSums) {
        initialize(narrowFrames, model.input, pieceFeature);
    } else {
        initialize(wideFrames, model.input, pieceFeature);
    }
}

void NnueAccumulator::afterMake(const Position& position, Move move, int captured) {
    ++ply;
    const int moving = position.cells[move.to];
    auto record = [&](auto& frames, int source, int destination, int removed) {
        if (ply == frames.size()) frames.emplace_back();
        auto& frame = frames[ply];
        frame.source = source;
        frame.destination = destination;
        frame.captured = removed;
    };
    if (!kingFrames.empty()) {
        if (ply == kingFrames.size()) kingFrames.emplace_back();
        const int before = kingFrames[ply - 1].buckets;
        auto& state = kingFrames[ply];
        const int after = (kind(moving) == 5 || kind(captured) == 5) ? kingBuckets(position) : before;
        state.buckets = after;
        state.rebucket.clear();
        record(wideFrames, foldedFeature(before, moving, move.from), foldedFeature(after, moving, move.to),
               captured ? foldedFeature(before, captured, move.to) : -1);
        if (before != after) {
            for (int piece : relatedPieces) {
                position.pieces[piece].forEach([&](int sq) {
                    if (sq != move.to)
                        state.rebucket.emplace_back(foldedFeature(before, piece, sq), foldedFeature(after, piece, sq));
                });
            }
        }
        return;
    }
    const int from = pieceFeature(moving, move.from), to = pieceFeature(moving, move.to);
    const int removed = captured ? pieceFeature(captured, move.to) : -1;
    if (model.narrowSums) record(narrowFrames, from, to, removed);
    else record(wideFrames, from, to, removed);
}

void NnueAccumulator::afterUndo() {
    --ply;
    computed = std::min(computed, ply);
}

template<class T>
const NnueAccumulator::Sums<T>& NnueAccumulator::values(const std::vector<Frame<T>>& frames) const {
    // A cutoff or cached static score can discard a branch without evaluating it.
    while (computed < ply) {
        const auto& parent = frames[computed].sums;
        const auto& child = frames[++computed];
        auto update = [&](const auto& rows) {
            const auto& from = rows[child.source];
            const auto& to = rows[child.destination];
            if (child.captured >= 0) {
                const auto& removed = rows[child.captured];
                for (int i = 0; i < NnueModel::hidden; ++i)
                    child.sums[i] = parent[i] - from[i] - removed[i] + to[i];
            } else {
                for (int i = 0; i < NnueModel::hidden; ++i)
                    child.sums[i] = parent[i] - from[i] + to[i];
            }
        };
        if constexpr (std::is_same_v<T, std::int32_t>) {
            if (!kingFrames.empty()) {
                const auto& rows = model.foldedInput;
                update(rows);
                for (const auto& [previous, current] : kingFrames[computed].rebucket) {
                    const auto& oldRow = rows[previous];
                    const auto& newRow = rows[current];
                    for (int i = 0; i < NnueModel::hidden; ++i) child.sums[i] += newRow[i] - oldRow[i];
                }
                continue;
            }
        }
        update(model.input);
    }
    return frames[ply].sums;
}

bool NnueAccumulator::operator==(const NnueAccumulator& other) const {
    if (&model != &other.model) return false;
    if (model.narrowSums) return values(narrowFrames) == other.values(other.narrowFrames);
    return values(wideFrames) == other.values(other.wideFrames);
}

namespace {
using WeightRow = std::array<std::int16_t, NnueModel::hidden>;

template<class T>
std::int32_t clippedDot(const std::array<T, NnueModel::hidden>& sums, const WeightRow& tempo, const WeightRow& weights) {
    // 128 * 127 * 32768 fits in int32.
    std::int32_t dot = 0;
    int i = 0;
#if defined(XIANGQI_NNUE_SSE2)
    const __m128i low=_mm_setzero_si128();
    const __m128i high=_mm_set1_epi16(127);
    __m128i accumulator=low;
    for (; i + 8 <= NnueModel::hidden; i += 8) {
        const auto turnWeights=_mm_loadu_si128(reinterpret_cast<const __m128i*>(tempo.data()+i));
        __m128i activated;
        if constexpr (std::is_same_v<T, std::int16_t>) {
            activated = _mm_add_epi16(_mm_loadu_si128(reinterpret_cast<const __m128i*>(sums.data()+i)),turnWeights);
        } else {
            const auto sign=_mm_srai_epi16(turnWeights,15);
            const auto first=_mm_add_epi32(
                _mm_loadu_si128(reinterpret_cast<const __m128i*>(sums.data()+i)),_mm_unpacklo_epi16(turnWeights,sign));
            const auto next=_mm_add_epi32(
                _mm_loadu_si128(reinterpret_cast<const __m128i*>(sums.data()+i+4)),_mm_unpackhi_epi16(turnWeights,sign));
            activated=_mm_packs_epi32(first,next);
        }
        const auto packed=_mm_min_epi16(_mm_max_epi16(activated,low),high);
        const auto outputWeights=_mm_loadu_si128(reinterpret_cast<const __m128i*>(weights.data()+i));
        accumulator=_mm_add_epi32(accumulator,_mm_madd_epi16(packed,outputWeights));
    }
    accumulator=_mm_add_epi32(accumulator,_mm_shuffle_epi32(accumulator,_MM_SHUFFLE(1,0,3,2)));
    accumulator=_mm_add_epi32(accumulator,_mm_shuffle_epi32(accumulator,_MM_SHUFFLE(2,3,0,1)));
    dot=_mm_cvtsi128_si32(accumulator);
#elif defined(XIANGQI_NNUE_NEON)
    const int16x8_t low=vdupq_n_s16(0),high=vdupq_n_s16(127);
    int32x4_t accumulator=vdupq_n_s32(0);
    for (; i + 8 <= NnueModel::hidden; i += 8) {
        const auto turnWeights=vld1q_s16(tempo.data()+i);
        int16x8_t activated;
        if constexpr (std::is_same_v<T, std::int16_t>) {
            activated=vaddq_s16(vld1q_s16(sums.data()+i),turnWeights);
        } else {
            const auto first=vaddw_s16(vld1q_s32(sums.data()+i),vget_low_s16(turnWeights));
            const auto next=vaddw_s16(vld1q_s32(sums.data()+i+4),vget_high_s16(turnWeights));
            activated=vcombine_s16(vqmovn_s32(first),vqmovn_s32(next));
        }
        const auto packed=vminq_s16(vmaxq_s16(activated,low),high);
        const auto outputWeights=vld1q_s16(weights.data()+i);
        accumulator=vmlal_s16(accumulator,vget_low_s16(packed),vget_low_s16(outputWeights));
        accumulator=vmlal_s16(accumulator,vget_high_s16(packed),vget_high_s16(outputWeights));
    }
#if defined(__aarch64__) || defined(_M_ARM64)
    dot=vaddvq_s32(accumulator);
#else
    dot=vgetq_lane_s32(accumulator,0)+vgetq_lane_s32(accumulator,1)+
        vgetq_lane_s32(accumulator,2)+vgetq_lane_s32(accumulator,3);
#endif
#endif
    for (; i < NnueModel::hidden; ++i)
        dot += std::clamp<std::int32_t>(sums[i] + tempo[i], 0, 127) * weights[i];
    return dot;
}
}

int NnueAccumulator::evaluate(const Position& position) const {
    const auto& head = model.sparseOutput && position.attackingPieces <= 3 ? *model.sparseOutput : model.output;
    static constexpr WeightRow zero{};
    const auto& tempo = position.turn ? model.input[turnFeature] : zero;
    const auto dot = model.narrowSums ? clippedDot(values(narrowFrames), tempo, head.weights)
                                      : clippedDot(values(wideFrames), tempo, head.weights);
    const auto correction = (std::int64_t(dot) + head.bias) / NnueModel::divisor;
    return position.base + static_cast<int>(std::clamp<std::int64_t>(correction, -4000, 4000));
}

int NnueAccumulator::searchScore(const Position& position) const {
    constexpr int imbalanceThreshold = 400, compensationAllowance = 200, transitionWidth = 200;
    const int raw = evaluate(position), residual = raw - position.base;
    const int imbalance = std::abs(position.base) - imbalanceThreshold;
    const int excess = std::abs(residual) - compensationAllowance;
    if (imbalance <= 0 || excess <= 0 || ((position.base < 0) == (residual < 0))) return raw;
    // In a materially uneven position, retain the first 200 points of
    // compensation. Gradually discount up to half of the excess.
    const int discount = (excess - excess / 2) * std::min(imbalance, transitionWidth) / transitionWidth;
    return raw + (residual < 0 ? discount : -discount);
}

}
