#include "nnue.hpp"
#include <algorithm>
#include <array>
#include <fstream>
#include <stdexcept>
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

#if defined(XIANGQI_NNUE_SSE2)
__m128i loadFourSignedWeights(const std::int16_t* weights) {
    const auto packed = _mm_loadl_epi64(reinterpret_cast<const __m128i*>(weights));
    return _mm_unpacklo_epi16(packed, _mm_srai_epi16(packed, 15));
}
#endif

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
    const bool kingConditioned = file.tellg() == static_cast<std::streamoff>(modelBytes(features + kingFeatures));
    const int featureCount = features + (kingConditioned ? kingFeatures : 0);
    const auto byteCount = modelBytes(featureCount);
    if (file.tellg() != static_cast<std::streamoff>(byteCount))
        throw std::invalid_argument("incorrect NNUE model length");
    std::vector<unsigned char> bytes(byteCount);
    file.seekg(0);
    if (!file.read(reinterpret_cast<char*>(bytes.data()), byteCount))
        throw std::invalid_argument("incomplete NNUE model");
    const auto& magic = kingConditioned ? magicV2 : magicV1;
    if (!std::equal(magic.begin(), magic.end(), bytes.begin()))
        throw std::invalid_argument("unsupported NNUE model format");
    const unsigned char* cursor = bytes.data() + magic.size();
    if (readLittle(cursor, 4) != static_cast<unsigned>(featureCount) || readLittle(cursor, 4) != hidden ||
        readLittle(cursor, 4) != divisor) throw std::invalid_argument("unsupported NNUE architecture");
    auto net = std::shared_ptr<NnueModel>(new NnueModel);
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
    readRow(net->output);
    net->outputBias = readSigned(cursor, 4);
    return net;
}

NnueAccumulator::NnueAccumulator(const NnueModel& network, const Position& position) : model(network), frames(1) {
    auto& sums = frames.front().sums;
    std::copy(model.hiddenBias.begin(), model.hiddenBias.end(), sums.begin());
    if (!model.foldedInput.empty()) {
        const int buckets = kingBuckets(position);
        kingFrames.push_back({buckets, {}});
        (position.own[0] | position.own[1]).forEach([&](int sq) {
            const auto& row = model.foldedInput[foldedFeature(buckets, position.cells[sq], sq)];
            for (int i = 0; i < NnueModel::hidden; ++i) sums[i] += row[i];
        });
        return;
    }
    auto add = [&](int feature) {
        const auto& row = model.input[feature];
        int i = 0;
#if defined(XIANGQI_NNUE_SSE2)
        for (; i + 4 <= NnueModel::hidden; i += 4) {
            const auto base = _mm_loadu_si128(reinterpret_cast<const __m128i*>(sums.data()+i));
            const auto weight = loadFourSignedWeights(row.data()+i);
            _mm_storeu_si128(reinterpret_cast<__m128i*>(sums.data()+i),_mm_add_epi32(base,weight));
        }
#elif defined(XIANGQI_NNUE_NEON)
        for (; i + 4 <= NnueModel::hidden; i += 4) {
            const auto base = vld1q_s32(sums.data()+i);
            const auto weight = vmovl_s16(vld1_s16(reinterpret_cast<const std::int16_t*>(row.data()+i)));
            vst1q_s32(sums.data()+i,vaddq_s32(base,weight));
        }
#endif
        for (; i < NnueModel::hidden; ++i) sums[i] += row[i];
    };
    (position.own[0] | position.own[1]).forEach([&](int square) {
        add(pieceFeature(position.cells[square], square));
    });
}

void NnueAccumulator::afterMake(const Position& position, Move move, int captured) {
    if (++ply == frames.size()) frames.emplace_back();
    auto& frame = frames[ply];
    const int moving = position.cells[move.to];
    if (!kingFrames.empty()) {
        if (ply == kingFrames.size()) kingFrames.emplace_back();
        const int before = kingFrames[ply - 1].buckets;
        auto& state = kingFrames[ply];
        const int after = (kind(moving) == 5 || kind(captured) == 5) ? kingBuckets(position) : before;
        state.buckets = after;
        state.rebucket.clear();
        frame.source = foldedFeature(before, moving, move.from);
        frame.destination = foldedFeature(after, moving, move.to);
        frame.captured = captured ? foldedFeature(before, captured, move.to) : -1;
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
    frame.source = pieceFeature(moving, move.from);
    frame.destination = pieceFeature(moving, move.to);
    frame.captured = captured ? pieceFeature(captured, move.to) : -1;
}

void NnueAccumulator::afterUndo() {
    --ply;
    computed = std::min(computed, ply);
}

const NnueAccumulator::Sums& NnueAccumulator::values() const {
    // A cutoff or cached static score can discard a branch without evaluating it.
    if (!kingFrames.empty()) {
        static constexpr NnueModel::WideRow zero{};
        const auto& rows = model.foldedInput;
        while (computed < ply) {
            const auto& parent = frames[computed].sums;
            const auto& child = frames[++computed];
            const auto& from = rows[child.source];
            const auto& to = rows[child.destination];
            const auto& removed = child.captured >= 0 ? rows[child.captured] : zero;
            for (int i = 0; i < NnueModel::hidden; ++i)
                child.sums[i] = parent[i] + to[i] - from[i] - removed[i];
            for (const auto& [previous, current] : kingFrames[computed].rebucket) {
                const auto& oldRow = rows[previous];
                const auto& newRow = rows[current];
                for (int i = 0; i < NnueModel::hidden; ++i) child.sums[i] += newRow[i] - oldRow[i];
            }
        }
        return frames[ply].sums;
    }
    static constexpr NnueModel::Row empty{};
    while (computed < ply) {
        const auto& parent = frames[computed].sums;
        const auto& child = frames[++computed];
        const auto& from = model.input[child.source];
        const auto& to = model.input[child.destination];
        const auto& removed = child.captured >= 0 ? model.input[child.captured] : empty;
        int i = 0;
#if defined(XIANGQI_NNUE_SSE2)
        for (; i + 4 <= NnueModel::hidden; i += 4) {
            const auto base = _mm_loadu_si128(reinterpret_cast<const __m128i*>(parent.data()+i));
            const auto added = loadFourSignedWeights(to.data()+i);
            const auto moved = loadFourSignedWeights(from.data()+i);
            const auto captured = loadFourSignedWeights(removed.data()+i);
            const auto value = _mm_sub_epi32(_mm_add_epi32(base,added),_mm_add_epi32(moved,captured));
            _mm_storeu_si128(reinterpret_cast<__m128i*>(child.sums.data()+i),value);
        }
#elif defined(XIANGQI_NNUE_NEON)
        for (; i + 4 <= NnueModel::hidden; i += 4) {
            const auto base = vld1q_s32(parent.data()+i);
            const auto added = vmovl_s16(vld1_s16(reinterpret_cast<const std::int16_t*>(to.data()+i)));
            const auto moved = vmovl_s16(vld1_s16(reinterpret_cast<const std::int16_t*>(from.data()+i)));
            const auto captured = vmovl_s16(vld1_s16(reinterpret_cast<const std::int16_t*>(removed.data()+i)));
            const auto value = vsubq_s32(vaddq_s32(base,added),vaddq_s32(moved,captured));
            vst1q_s32(child.sums.data()+i,value);
        }
#endif
        for (; i < NnueModel::hidden; ++i)
            child.sums[i] = parent[i] + to[i] - from[i] - removed[i];
    }
    return frames[ply].sums;
}

int NnueAccumulator::evaluate(const Position& position) const {
    // 128 * 127 * 32768 fits in int32; the file's int32 output bias can require a wider sum.
    std::int32_t dot = 0;
    const auto& sums = values();
    static constexpr NnueModel::Row zero{};
    const auto& tempo = position.turn ? model.input[turnFeature] : zero;
    int i = 0;
#if defined(XIANGQI_NNUE_SSE2)
    const __m128i low=_mm_setzero_si128();
    const __m128i high=_mm_set1_epi16(127);
    __m128i accumulator=low;
    for (; i + 8 <= NnueModel::hidden; i += 8) {
        const auto turnWeights=_mm_loadu_si128(reinterpret_cast<const __m128i*>(tempo.data()+i));
        const auto sign=_mm_srai_epi16(turnWeights,15);
        const auto first=_mm_add_epi32(
            _mm_loadu_si128(reinterpret_cast<const __m128i*>(sums.data()+i)),_mm_unpacklo_epi16(turnWeights,sign));
        const auto next=_mm_add_epi32(
            _mm_loadu_si128(reinterpret_cast<const __m128i*>(sums.data()+i+4)),_mm_unpackhi_epi16(turnWeights,sign));
        // Saturating to int16 first preserves every value inside the activation range.
        const auto packed=_mm_min_epi16(_mm_max_epi16(_mm_packs_epi32(first,next),low),high);
        const auto weights=_mm_loadu_si128(reinterpret_cast<const __m128i*>(model.output.data()+i));
        accumulator=_mm_add_epi32(accumulator,_mm_madd_epi16(packed,weights));
    }
    accumulator=_mm_add_epi32(accumulator,_mm_shuffle_epi32(accumulator,_MM_SHUFFLE(1,0,3,2)));
    accumulator=_mm_add_epi32(accumulator,_mm_shuffle_epi32(accumulator,_MM_SHUFFLE(2,3,0,1)));
    dot=_mm_cvtsi128_si32(accumulator);
#elif defined(XIANGQI_NNUE_NEON)
    const int16x8_t low=vdupq_n_s16(0),high=vdupq_n_s16(127);
    int32x4_t accumulator=vdupq_n_s32(0);
    for (; i + 8 <= NnueModel::hidden; i += 8) {
        const auto turnWeights=vld1q_s16(tempo.data()+i);
        const auto first=vaddw_s16(vld1q_s32(sums.data()+i),vget_low_s16(turnWeights));
        const auto next=vaddw_s16(vld1q_s32(sums.data()+i+4),vget_high_s16(turnWeights));
        const auto packed=vminq_s16(vmaxq_s16(vcombine_s16(vqmovn_s32(first),vqmovn_s32(next)),low),high);
        const auto weights=vld1q_s16(model.output.data()+i);
        accumulator=vmlal_s16(accumulator,vget_low_s16(packed),vget_low_s16(weights));
        accumulator=vmlal_s16(accumulator,vget_high_s16(packed),vget_high_s16(weights));
    }
#if defined(__aarch64__) || defined(_M_ARM64)
    dot=vaddvq_s32(accumulator);
#else
    dot=vgetq_lane_s32(accumulator,0)+vgetq_lane_s32(accumulator,1)+
        vgetq_lane_s32(accumulator,2)+vgetq_lane_s32(accumulator,3);
#endif
#endif
    for (; i < NnueModel::hidden; ++i)
        dot += std::clamp<std::int32_t>(sums[i] + tempo[i], 0, 127) * model.output[i];
    const auto correction = (std::int64_t(dot) + model.outputBias) / NnueModel::divisor;
    return position.base + static_cast<int>(std::clamp<std::int64_t>(correction, -4000, 4000));
}

}
