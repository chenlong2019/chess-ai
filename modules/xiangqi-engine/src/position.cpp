#include "xiangqi.hpp"
#include "square_values.hpp"
#include <algorithm>
#include <cstdlib>
#include <stdexcept>

namespace xiangqi {
namespace {
bool inside(int x,int y) { return x>=0 && x<9 && y>=0 && y<10; }
bool palace(int x,int y,int color) { return x>=3 && x<=5 && (color ? y<=2 : y>=7); }
constexpr int directions[][2]={{1,0},{-1,0},{0,1},{0,-1}};
constexpr int diagonals[][2]={{1,1},{-1,1},{1,-1},{-1,-1}};
constexpr int horses[][2]={{-2,-1},{-2,1},{2,-1},{2,1},{-1,-2},{1,-2},{-1,2},{1,2}};
int signedValue(int p,int s) { return (side(p)?-1:1)*squareValue[p][s]; }
}
Geometry::Geometry() {
    std::uint64_t seed=0x72b51a09;
    auto next=[&]() {
        auto z=(seed+=0x9e3779b97f4a7c15ULL);
        z=(z^(z>>30))*0xbf58476d1ce4e5b9ULL;
        z=(z^(z>>27))*0x94d049bb133111ebULL;
        return z^(z>>31);
    };
    for(int s=0;s<90;++s) {
        int x=s%9,y=s/9;
        for(int d=0;d<4;++d) {
            auto [dx,dy]=directions[d];
            for(int a=x+dx,b=y+dy;inside(a,b);a+=dx,b+=dy) rays[s][d].push_back(b*9+a);
        }
        for(int p=0;p<15;++p) {
            keys[s][p]=next();
            int k=kind(p), c=side(p);
            auto add=[&](int dx,int dy) {
                int a=x+dx,b=y+dy;
                if(!inside(a,b) || ((k==4||k==5)&&!palace(a,b,c)) || (k==3 && (c?b>4:b<5))) return;
                steps[p][s].push_back({9*b+a,k==2||k==3?s+9*(dy/2)+dx/2:-1});
            };
            if(k==2) for(auto [dx,dy]:horses) add(dx,dy);
            if(k==3||k==4) for(auto [dx,dy]:diagonals) add(dx*(k==3?2:1),dy*(k==3?2:1));
            if(k==5) for(auto [dx,dy]:directions) add(dx,dy);
            if(k==7) {
                add(0,c?1:-1);
                if(c?y>=5:y<=4) { add(-1,0); add(1,0); }
            }
        }
    }
    turnKey=next();
}
const Geometry& geometry() { static const Geometry g; return g; }
std::string Move::code() const {
    if(from<0) return "none";
    return std::to_string(from%9)+std::to_string(from/9)+std::to_string(to%9)+std::to_string(to/9);
}
Position Position::parse(const std::string& board,int color) {
    if(board.size()!=99 || (color!=0 && color!=1)) throw std::invalid_argument("invalid board or turn");
    Position pos;
    pos.turn=color;
    pos.hash=color?0:geometry().turnKey;
    for(int s=0;s<90;++s) {
        int i=s+s/9;
        if(s && s%9==0 && board[i-1]!='/') throw std::invalid_argument("invalid rank");
        char ch=board[i];
        int p= ch>='0'&&ch<='9'?ch-'0':ch>='a'&&ch<='e'?10+ch-'a':-1;
        if(p<0) throw std::invalid_argument("invalid piece");
        pos.cells[s]=p;
        if(p) pos.hash^=geometry().keys[s][p];
        if(kind(p)==5) {
            if(pos.king[side(p)]>=0 || !palace(s%9,s/9,side(p))) throw std::invalid_argument("invalid king");
            pos.king[side(p)]=s;
        }
        pos.base+=signedValue(p,s);
    }
    if(pos.king[0]<0 || pos.king[1]<0) throw std::invalid_argument("missing king");
    return pos;
}
int Position::make(Move m) {
    int p=cells[m.from], cap=cells[m.to];
    const auto& g=geometry();
    hash^=g.keys[m.from][p]^g.keys[m.to][p]^g.turnKey;
    if(cap) hash^=g.keys[m.to][cap];
    base+=signedValue(p,m.to)-signedValue(p,m.from)-signedValue(cap,m.to);
    cells[m.from]=0; cells[m.to]=p;
    if(kind(p)==5) king[turn]=m.to;
    turn^=1;
    return cap;
}
void Position::undo(Move m,int cap) {
    int p=cells[m.to];
    turn^=1;
    const auto& g=geometry();
    hash^=g.keys[m.from][p]^g.keys[m.to][p]^g.turnKey;
    if(cap) hash^=g.keys[m.to][cap];
    base-=signedValue(p,m.to)-signedValue(p,m.from)-signedValue(cap,m.to);
    cells[m.from]=p; cells[m.to]=cap;
    if(kind(p)==5) king[turn]=m.from;
}
bool Position::check(int color) const {
    const int s=king[color], enemy=color^1;
    const auto& g=geometry();
    for(int d=0;d<4;++d) {
        bool screen=false;
        for(int to:g.rays[s][d]) {
            int p=cells[to];
            if(!p) continue;
            if(side(p)==enemy) {
                if(screen && kind(p)==6) return true;
                if(!screen && (kind(p)==1 || (d>=2 && kind(p)==5))) return true;
            }
            if(screen) break;
            screen=true;
        }
    }
    // The reverse horse step has a different leg from the forward step.
    for(auto st:g.steps[2][s]) if(cells[st.to]==2+enemy*7) {
        int dx=s%9-st.to%9,dy=s/9-st.to/9;
        if(!cells[st.to+9*(dy/2)+dx/2]) return true;
    }
    int x=s%9,y=s/9,py=y+(enemy?-1:1),pawn=7+7*enemy;
    if(inside(x,py) && cells[9*py+x]==pawn) return true;
    return (enemy?y>=5:y<=4) && ((x && cells[s-1]==pawn)||(x<8 && cells[s+1]==pawn));
}
namespace {
// The visitor runs only after undo, including when it stops enumeration early.
template<class Visitor>
bool visitLegal(Position& pos,bool capturesOnly,Visitor visit) {
    const auto& cells=pos.cells;
    const int turn=pos.turn;
    const auto& g=geometry();
    for(int s=0;s<90;++s) {
        int p=cells[s];
        if(!p || side(p)!=turn) continue;
        auto add=[&](int to) {
            int dest=cells[to];
            if(dest?(side(dest)==turn||kind(dest)==5):capturesOnly) return false;
            Move m{s,to};
            int cap=pos.make(m);
            bool safe=!pos.check(turn);
            pos.undo(m,cap);
            return safe && visit(m);
        };
        if(kind(p)==1 || kind(p)==6) for(const auto& ray:g.rays[s]) {
            bool screen=false;
            for(int to:ray) {
                if(!cells[to]) { if(!screen && !capturesOnly && add(to)) return true; continue; }
                if(kind(p)==1 || screen) { if(add(to)) return true; break; }
                screen=true;
            }
        }
        for(auto st:g.steps[p][s]) if((st.block<0 || !cells[st.block]) && add(st.to)) return true;
    }
    return false;
}
}
bool Position::hasLegalMove() {
    return visitLegal(*this,false,[](Move){return true;});
}
void Position::legal(std::vector<Move>& out,bool capturesOnly) {
    out.clear();
    visitLegal(*this,capturesOnly,[&](Move m){out.push_back(m); return false;});
}
std::vector<Move> Position::legal(bool capturesOnly) {
    std::vector<Move> out;
    out.reserve(48);
    legal(out,capturesOnly);
    return out;
}
std::uint64_t perft(Position& p,int depth) {
    if(!depth) return 1;
    auto moves=p.legal();
    if(depth==1) return moves.size();
    std::uint64_t sum=0;
    for(Move m:moves) { int cap=p.make(m); sum+=perft(p,depth-1); p.undo(m,cap); }
    return sum;
}
}

