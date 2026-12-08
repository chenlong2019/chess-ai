#pragma once
#include <cstdint>
#if defined(_MSC_VER) && !defined(__clang__)
#include <intrin.h>
#endif

namespace xiangqi {

// Squares 0..63 live in lo and squares 64..89 in hi.
struct Bitboard {
    std::uint64_t lo=0, hi=0;

private:
    // Callers only pass nonzero words.
    static int firstBit(std::uint64_t word) {
#if defined(__GNUC__) || defined(__clang__)
        return __builtin_ctzll(word);
#elif defined(_MSC_VER) && (defined(_M_X64) || defined(_M_ARM64))
        unsigned long index;
        _BitScanForward64(&index,word);
        return static_cast<int>(index);
#else
        int index=0;
        while(!(word&1)) { word>>=1; ++index; }
        return index;
#endif
    }
public:
    void set(int s) {
        (s<64?lo:hi)|=std::uint64_t{1}<<(s%64);
    }
    void reset(int s) {
        (s<64?lo:hi)&=~(std::uint64_t{1}<<(s%64));
    }
    bool has(int s) const {
        return ((s<64?lo:hi)>>(s%64))&1;
    }
    bool any() const { return (lo|hi)!=0; }
    int pop() {
        if(!any()) return -1;
        const int base=lo?0:64;
        auto& word=lo?lo:hi;
        const int bit=firstBit(word);
        word&=word-1;
        return base+bit;
    }
    template<class Visitor> void forEach(Visitor visit) const {
        const std::uint64_t words[]={lo,hi};
        for(int half=0;half<2;++half) {
            auto bits=words[half];
            while(bits) {
                visit(half*64+firstBit(bits));
                bits&=bits-1;
            }
        }
    }
    int count() const {
#if defined(__GNUC__) || defined(__clang__)
        return __builtin_popcountll(lo)+__builtin_popcountll(hi);
#else
        int n=0;
        for(auto bits:{lo,hi}) while(bits) { bits&=bits-1; ++n; }
        return n;
#endif
    }
    friend bool operator==(Bitboard a,Bitboard b) { return a.lo==b.lo && a.hi==b.hi; }
    Bitboard& operator^=(Bitboard other) { lo^=other.lo; hi^=other.hi; return *this; }
    Bitboard& operator|=(Bitboard other) { lo|=other.lo; hi|=other.hi; return *this; }
    friend Bitboard operator|(Bitboard a,Bitboard b) { return {a.lo|b.lo,a.hi|b.hi}; }
    friend Bitboard operator&(Bitboard a,Bitboard b) { return {a.lo&b.lo,a.hi&b.hi}; }
    friend Bitboard operator~(Bitboard a) { return {~a.lo,~a.hi&((std::uint64_t{1}<<26)-1)}; }
};

}
