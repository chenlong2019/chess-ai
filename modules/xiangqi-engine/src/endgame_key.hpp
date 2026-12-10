#pragma once
#include "xiangqi.hpp"

namespace xiangqi::endgame_key {
using Key=std::uint64_t;
inline constexpr int pieceBits=11;
inline constexpr Key pieceMask=(Key{1}<<pieceBits)-1;

// A turn prefix (1 for Red, 2 for Black) followed by the occupied squares
// in ascending order. Each piece code and square fit in one 11-bit entry.
inline Key pack(const Position& position) {
    Key key=1+position.turn;
    (position.own[0]|position.own[1]).forEach([&](int square) {
        key=(key<<pieceBits)|(position.cells[square]*90+square);
    });
    return key;
}

inline Key afterMove(Key parent,Move move,int movingPiece) {
    Key child=0;
    unsigned shift=0;
    auto append=[&](int entry) {
        child |= Key(entry)<<shift;
        shift+=pieceBits;
    };
    // Reading from the low bits visits at most five pieces, from the highest
    // square down. Drop the source and any capture, inserting the destination
    // at its sorted position so every path to the same board has the same key.
    const int destination=movingPiece*90+move.to;
    bool inserted=false;
    while(parent>2) {
        const int entry=int(parent&pieceMask);
        const int square=entry%90;
        parent>>=pieceBits;
        if(!inserted && move.to>=square) {
            append(destination);
            inserted=true;
        }
        if(square!=move.from && square!=move.to) append(entry);
    }
    if(!inserted) append(destination);
    const Key nextTurn=3-parent;
    return child | (nextTurn<<shift);
}
}
