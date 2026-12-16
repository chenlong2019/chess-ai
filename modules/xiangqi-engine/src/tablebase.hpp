#pragma once
#include "xiangqi.hpp"
#include <optional>
#include <unordered_map>

namespace xiangqi::tb {
using Byte = std::uint8_t;
using Bytes = std::vector<Byte>;
// Distances end at mate, stalemate, or a capture into a smaller certified class.
// A draw carries a rank used to break sequences of checks and chasing moves.
static_assert(nonCaptureLimit==60);
constexpr Byte invalid=0, loss=1, win=61, draw=122, maxDraw=169;
// Rule-dependent proofs store a canonical legal move ordinal. Only an
// independently verified rank can authorize reuse with a nonempty history.
constexpr Byte ruleWin=170, ruleLoss=210, ruleEnd=250;
constexpr Byte moverSafe=252, otherSafe=253, unknown=255;
constexpr Byte cycleFlag=64,rankMask=63;
// Verified maximum difference between any two entries of the same loop.
constexpr int cycleSpread=3;
inline bool losing(Byte v) { return v>=loss && v<=win; }
inline bool winning(Byte v) { return v>win && v<draw; }
inline bool drawing(Byte v) { return v>=draw && v<=maxDraw; }
inline bool special(Byte v) { return v>=ruleWin && v<ruleEnd; }
inline bool proven(Byte v) { return v>0 && v<ruleEnd; }
inline int distance(Byte v) { return winning(v)?v-win:losing(v)?v-loss:0; }
inline int outcome(Byte v) { return special(v)?(v<ruleLoss?1:-1):winning(v)-losing(v); }
inline bool safeForMover(Byte v) { return outcome(v)>0||drawing(v)||v==moverSafe; }
inline bool safeForOther(Byte v) { return outcome(v)<0||drawing(v)||v==otherSafe; }
inline int vertical(int s) { return (9-s/9)*9+s%9; }
inline int horizontal(int s) { return s+8-2*(s%9); }
inline bool mirror(int r,int b) { return r%9>4 || (r%9==4 && b%9>4); }
// High nibbles encode the stronger (more pieces, then lexicographically first)
// army's sorted extras, low nibble the other army. Generals are implicit.
struct Material { int id; bool swap; };
Material material(const Position& pos);
std::vector<Move> orderedMoves(const Position& pos);
std::vector<int> classes(int pieces);
struct Domain {
    int n=0;
    std::array<int,90> square{},ordinal{};
};
const Domain& domain(int code);
// Six to eight men are supported only for a horse with home defenders
// against a bare general or one advisor, including the horse-capture leaves.
constexpr int maxTablePieces=8;
using Squares=std::array<int,maxTablePieces>;
struct Layout {
    int id, count=2, slots=90;
    std::string name;
    Squares codes{{5,12}};
    std::array<const Domain*,maxTablePieces> domains{};
    explicit Layout(int tag);
    int index(const Position& pos,bool swap=false) const;
    // Caller supplies a valid pair of generals. Same-colour duplicates may
    // change order after a move or reflection. Sort them before indexing.
    int encode(const Squares& squares,int turn,bool reflect) const;
    void decode(int offset,Squares& squares) const;
    bool position(int offset,Position& pos) const;
};
struct Entry { Layout layout; Bytes data; };
constexpr int blockSize=16384;
std::uint32_t checksum(const Bytes& bytes);
void save(const std::string& file,const Entry& entry);
Entry read(const std::string& file,int id);
void saveRanks(const std::string& file,const Entry& entry,const Bytes& ranks);
Bytes readRanks(const std::string& file,const Entry& entry);
struct Result { Move move; int outcome, distance; }; // Zero distance means no conversion bound.
struct Checked { Move move; int outcome, nodes; };
class PageCache;
class Store {
    std::string folder;
    std::unordered_map<int,Entry> loaded;
    std::shared_ptr<PageCache> pages;
public:
    // Builders repeatedly scan entire capture classes. Live play only loads
    // the individual blocks needed by the root and its legal successors.
    explicit Store(std::string path,bool paged=false);
    const Entry& get(int tag);
    Byte at(const Position& pos);
    // Test if the stored strategy is disjoint from dangerous earlier visits
    // and still has enough time to complete a conversion.
    bool reusable(const Position& pos,const std::vector<StepRecord>& history);
    // No exception or guessed result for missing/corrupt data, rule ambiguity,
    // noncanonical setups or unsupported material. The caller can still search.
    std::optional<Result> probe(const Position& pos,const std::vector<StepRecord>& history,
                                const std::vector<Move>& bans);
    // Optional, bounded second pass after a miss. No position-only cache is
    // valid here. A teacher must never displace a proof inside this budget.
    std::optional<Checked> prove(const Position& pos,const std::vector<StepRecord>& history);
};
}
