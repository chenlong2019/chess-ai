#include "tablebase.hpp"
#include <algorithm>
#include <filesystem>
#include <fstream>
#include <list>
#include <stdexcept>

namespace xiangqi::tb {
namespace {
constexpr int types[]={1,2,3,4,6,7};
// High digits: optional H, up to two E and two A. Low digit: A or none.
// Include the purely defensive leaves after the lone horse is taken.
constexpr int guardClasses[]={
    0x2334,0x2344,0x2444,       // HEE-A, HEA-A, HAA-A
    0x23340,0x23440,            // HEEA-, HEAA-
    0x23344,0x23444,0x233440,   // HEEA-A, HEAA-A, HEEAA-
    0x233444,                   // HEEAA-A
    0x3344,0x3444,0x33440,0x33444 // EEA-A, EAA-A, EEAA-, EEAA-A
};
bool guardClass(int tag) {
    return std::find(std::begin(guardClasses),std::end(guardClasses),tag)!=std::end(guardClasses);
}
constexpr int pairsOf(int n) { return n*(n-1)/2; }
constexpr char letters[]="_RHEAKCP";
constexpr int pairs[][2]={{3,3},{3,4},{3,5},{4,3},{4,4}};
const auto domains=[] {
    std::array<Domain,15> all{};
    for(int code=1;code<=14;++code) {
        auto& d=all[code];
        d.ordinal.fill(-1);
        for(int s=0;s<90;++s) {
            const int x=s%9,y=s/9;
            if(kind(code)==3 && !(((y==5||y==9)&&(x==2||x==6)) || (y==7 && x%4==0))) continue;
            if(kind(code)==4 && !(((y==7||y==9)&&(x==3||x==5)) || (y==8 && x==4))) continue;
            if(kind(code)==7 && (y>6 || (y>=5 && x%2))) continue;
            const int square=side(code)?vertical(s):s;
            d.ordinal[square]=d.n;
            d.square[d.n++]=square;
        }
    }
    return all;
}();
void put(std::ostream& out,std::uint32_t value) {
    for(int shift=0;shift<32;shift+=8) out.put(char(value>>shift));
}
std::uint32_t take(std::istream& in) {
    std::uint32_t result=0;
    for(int shift=0;shift<32;shift+=8) result|=std::uint32_t(in.get())<<shift;
    return result;
}
constexpr std::uint32_t magic=0x32545158u; // XQT2, little endian
constexpr std::uint32_t rankMagic=0x31525158u; // XQR1, bound to the XQT2 payload
constexpr std::uint32_t basis=2166136261u;
std::uint32_t digest(const Byte* data,int size,std::uint32_t h=basis) {
    for(int i=0;i<size;++i) h=(h^data[i])*16777619u;
    return h;
}
// Bind a block to its class, offset and table generation as well as its data.
std::uint32_t seed(int tag,int block,std::uint32_t hash) {
    return basis ^ unsigned(tag) ^ (unsigned(block)<<16) ^ hash;
}
struct TableFile {
    Layout layout;
    std::ifstream stream;
    std::uint32_t hash,base;
    int header;
    TableFile(const std::string& file,int id,std::optional<std::uint32_t> parent={}):layout(id),
        stream(std::filesystem::u8path(file),std::ios::binary),base(parent.value_or(0)),header(parent?20:16) {
        if(!stream || take(stream)!=(parent?rankMagic:magic) || int(take(stream))!=id || int(take(stream))!=layout.slots)
            throw std::runtime_error("missing or invalid table: "+file);
        hash=take(stream);
        if(parent && take(stream)!=base) throw std::runtime_error("mismatched rank table: "+file);
        const auto blocks=(layout.slots+blockSize-1)/blockSize;
        stream.seekg(0,std::ios::end);
        if(stream.tellg()!=header+layout.slots+blocks*4) throw std::runtime_error("truncated table: "+file);
    }
    void readBlock(int block,Byte* destination) {
        int n=std::min(blockSize,layout.slots-block*blockSize);
        stream.seekg(header+block*(4+blockSize));
        const auto expected=take(stream);
        if(!stream.read(reinterpret_cast<char*>(destination),n) ||
           expected!=digest(destination,n,seed(layout.id,block,hash)^base))
            throw std::runtime_error("invalid block: "+layout.name+"/"+std::to_string(block));
    }
};
}
const Domain& domain(int code) { return domains.at(code); }
Material material(const Position& pos) {
    const int count=(pos.own[0]|pos.own[1]).count();
    if(count>maxTablePieces) return {-1,false};
    int tag[2]{};
    for(int c=0;c<2;++c) for(int k:types) {
        int n=pos.pieces[k+7*c].count();
        if(n>2 && k!=7) return {-1,false};
        while(n--) tag[c]=tag[c]*16+k;
    }
    const bool swap=tag[1]>=16 || (!tag[0] && tag[1]) || (tag[1] && tag[0]<16 && tag[0]>tag[1]);
    // Only one digit is reserved for the smaller army. Reject two-sided
    // groups before combining them, even if their digits would alias a table.
    if(tag[!swap]>=16) return {-1,false};
    const int id=tag[swap]*16+tag[!swap];
    if(count>5 && !guardClass(id)) return {-1,false};
    return {id,swap};
}
std::vector<Move> orderedMoves(const Position& pos) {
    const bool swap=material(pos).swap;
    const bool reflect=mirror(pos.king[swap],pos.king[!swap]);
    auto square=[&](int s) { if(swap) s=vertical(s);return reflect?horizontal(s):s; };
    auto key=[&](Move m){return 90*square(m.from)+square(m.to);};
    auto moves=pos.legal();
    std::sort(moves.begin(),moves.end(),[&](Move a,Move b){return key(a)<key(b);});
    return moves;
}
std::vector<int> classes(int pieces) {
    std::vector<int> result;
    if(pieces>5) {
        for(int id:guardClasses) if(Layout(id).count==pieces) result.push_back(id);
        return result;
    }
    if(pieces==2) result.push_back(0);
    for(int a:types) {
        if(pieces==3) result.push_back(16*a);
        for(int b:types) if(a<=b) {
            if(pieces==4) {result.push_back(256*a+16*b);result.push_back(16*a+b);}
            if(pieces==5) for(int c:types) {
                result.push_back(256*a+16*b+c);
                if(b<=c && (a!=c || c==7)) result.push_back(4096*a+256*b+16*c);
            }
        }
    }
    return result;
}
Layout::Layout(int tag):id(tag) {
    const bool extended=guardClass(tag);
    for(int shift:{20,16,12,8,4,0}) {
        if(!shift) name+='-';
        const int k=(tag>>shift)&15;
        if(!k) continue;
        if(k>7 || k==5 || (count>=5 && !extended)) throw std::invalid_argument("invalid material");
        name+=letters[k];
        codes[count]=shift?k:k+7;
        domains[count]=&domain(codes[count]);
        const int size=domains[count]->n;
        // Preserve every existing 2..5-man offset. Larger tables store each
        // identical pair just once, ranked by its higher then lower ordinal.
        if(extended && codes[count]==codes[count-1]) slots=slots/size*pairsOf(size);
        else slots*=size;
        ++count;
    }
    if(!tag) name="KK";
}
int Layout::encode(const Squares& squares,int turn,bool reflect) const {
    const int r=squares[0],b=squares[1];
    const int rx=reflect?8-r%9:r%9,bx=reflect?8-b%9:b%9;
    const int palace=((r/9-7)*3+b/9)*5+(rx-3)*3+bx-3;
    int n=palace;
    for(int i=2;i<count;) {
        const auto& d=*domains[i];
        auto ordinal=[&](int j){return d.ordinal[reflect?horizontal(squares[j]):squares[j]];};
        int a=ordinal(i++);
        if(a<0) return -1;
        if(i<count && codes[i]==codes[i-1]) {
            int b2=ordinal(i++);
            if(b2<0) return -1;
            if(a>b2) std::swap(a,b2);
            if(count>5) {
                if(a==b2) return -1;
                n=n*pairsOf(d.n)+pairsOf(b2)+a;
                continue;
            }
            if(i<count && codes[i]==codes[i-1]) {
                int c=ordinal(i++);
                if(c<0) return -1;
                if(c<b2) std::swap(c,b2);
                if(b2<a) std::swap(a,b2);
                n=(n*d.n+a)*d.n+b2;
                a=c;
            } else { n=n*d.n+a; a=b2; }
        }
        n=n*d.n+a;
    }
    return n*2+turn;
}
int Layout::index(const Position& pos,bool swap) const {
    Squares sq{};
    Bitboard group;
    for(int i=0;i<count;++i) {
        const int code=codes[i];
        if(!i || codes[i-1]!=code) group=pos.pieces[swap?kind(code)+7*(1-side(code)):code];
        if(!group.any()) return -1;
        int s=group.pop();
        sq[i]=swap?vertical(s):s;
    }
    return encode(sq,pos.turn^swap,mirror(sq[0],sq[1]));
}
void Layout::decode(int offset,Squares& squares) const {
    int index=offset/2;
    for(int i=count-1;i>=2;--i) {
        const auto& d=*domains[i];
        if(count>5 && codes[i]==codes[i-1]) {
            const int pair=index%pairsOf(d.n);
            index/=pairsOf(d.n);
            int b=1;
            while(pairsOf(b+1)<=pair) ++b;
            squares[i]=d.square[b];
            squares[--i]=d.square[pair-pairsOf(b)];
        } else {
            squares[i]=d.square[index%d.n];
            index/=d.n;
        }
    }
    squares[0]=63+9*(index/15)+pairs[index%5][0];
    squares[1]=9*((index/5)%3)+pairs[index%5][1];
}
bool Layout::position(int offset,Position& pos) const {
    Squares sq{};
    decode(offset,sq);
    for(int i=2;i<count;++i) {
        for(int j=0;j<i;++j) {
            if(sq[i]==sq[j]) return false;
            if(codes[i]==codes[j]) {
                const auto& d=*domains[i];
                if(d.ordinal[sq[i]]<=d.ordinal[sq[j]]) return false;
                if(kind(codes[i])==7 && sq[i]%9==sq[j]%9 && d.ordinal[sq[j]]>=45) return false;
            }
        }
    }
    pos=Position{};
    pos.turn=offset%2;
    pos.king={sq[0],sq[1]};
    const auto& g=geometry();
    pos.hash=pos.turn?0:g.turnKey;
    for(int i=0;i<count;++i) {
        const int code=codes[i],s=sq[i];
        pos.cells[s]=Byte(code);
        pos.own[side(code)].set(s);
        pos.pieces[code].set(s);
        pos.ranks[s/9]|=1u<<(s%9);
        pos.files[s%9]|=1u<<(s/9);
        pos.hash^=g.keys[s][code];
        pos.attackingPieces+=attackingPiece(code);
    }
    return !pos.check(1-pos.turn); // Also rejects facing generals.
}
std::uint32_t checksum(const Bytes& bytes) {
    return digest(bytes.data(),int(bytes.size()));
}
static void saveData(const std::string& file,const Layout& layout,const Bytes& data,std::optional<std::uint32_t> parent) {
    if(int(data.size())!=layout.slots) throw std::runtime_error("invalid data size: "+file);
    std::ofstream out(std::filesystem::u8path(file),std::ios::binary);
    out.exceptions(std::ios::badbit|std::ios::failbit);
    const auto hash=checksum(data);
    put(out,parent?rankMagic:magic);put(out,layout.id);put(out,layout.slots);put(out,hash);
    if(parent)put(out,*parent);
    for(int offset=0;offset<layout.slots;offset+=blockSize) {
        const int n=std::min(blockSize,layout.slots-offset);
        const auto start=data.data()+offset;
        put(out,digest(start,n,seed(layout.id,offset/blockSize,hash)^parent.value_or(0)));
        out.write(reinterpret_cast<const char*>(start),n);
    }
    out.close();
}
void save(const std::string& file,const Entry& entry) {
    saveData(file,entry.layout,entry.data,{});
}
void saveRanks(const std::string& file,const Entry& entry,const Bytes& ranks) {
    saveData(file,entry.layout,ranks,checksum(entry.data));
}
static Bytes readData(const std::string& file,TableFile& input) {
    Bytes data(input.layout.slots);
    for(int i=0;i<input.layout.slots;i+=blockSize) input.readBlock(i/blockSize,data.data()+i);
    if(input.hash!=checksum(data)) throw std::runtime_error("invalid table payload: "+file);
    return data;
}
Entry read(const std::string& file,int id) {
    TableFile input(file,id);
    return {input.layout,readData(file,input)};
}
Bytes readRanks(const std::string& file,const Entry& entry) {
    TableFile input(file,entry.layout.id,checksum(entry.data));
    return readData(file,input);
}
// Bound both memory and file handles in a resident probe worker. Reading a
// fresh five-man class must not require scanning a 65 MB file on the clock.
class PageCache {
    using Keys=std::list<std::uint64_t>;
    struct Page { Bytes data; std::uint32_t generation; Keys::iterator recency; };
    struct OpenFile : TableFile {
        using TableFile::TableFile;
        std::uint64_t touched=0;
    };
    std::uint64_t tick=0;
    std::unordered_map<int,OpenFile> files;
    Keys recent;
    std::unordered_map<std::uint64_t,Page> cached;
    OpenFile& open(const std::string& folder,int id,std::optional<std::uint32_t> parent={}) {
        const int tag=id|(parent?0x8000:0);
        auto file=files.find(tag);
        if(file!=files.end() && parent && file->second.base!=*parent) {
            files.erase(file);file=files.end();
        }
        if(file==files.end()) {
            if(files.size()>=16) {
                auto oldest=std::min_element(files.begin(),files.end(),[](const auto& a,const auto& b) {
                    return a.second.touched<b.second.touched;
                });
                files.erase(oldest);
            }
            file=files.try_emplace(tag,folder+"/"+Layout(id).name+(parent?".xqr":".xqt"),id,parent).first;
        }
        file->second.touched=++tick;
        return file->second;
    }
public:
    Byte at(const std::string& folder,const Position& pos,Material m,bool ranks=false) {
        auto& primary=open(folder,m.id);
        auto& table=ranks?open(folder,m.id,primary.hash):primary;
        const int index=table.layout.index(pos,m.swap);
        if(index<0 || index>=table.layout.slots) return invalid;
        const int block=index/blockSize;
        const auto key=(std::uint64_t(block)<<32)|unsigned(m.id|(ranks?0x8000:0));
        auto page=cached.find(key);
        // Evict only the least recently used block. Capture classes stay hot
        // across large scans, even after a file is closed and later reopened.
        if(page==cached.end() || page->second.generation!=table.hash) {
            Bytes bytes(std::min(blockSize,table.layout.slots-block*blockSize));
            table.readBlock(block,bytes.data());
            if(page!=cached.end()) {
                page->second.data=std::move(bytes);
                page->second.generation=table.hash;
            } else {
                if(cached.size()>=128) {
                    cached.erase(recent.back());
                    recent.pop_back();
                }
                recent.push_front(key);
                page=cached.emplace(key,Page{std::move(bytes),table.hash,recent.begin()}).first;
            }
        }
        recent.splice(recent.begin(),recent,page->second.recency);
        return page->second.data[index%blockSize];
    }
};
Store::Store(std::string path,bool paged):folder(std::move(path)),pages(paged?std::make_shared<PageCache>():nullptr) {}
const Entry& Store::get(int tag) {
    const auto found=loaded.find(tag);
    if(found!=loaded.end()) return found->second;
    const Layout layout(tag);
    if(layout.count==5) for(auto i=loaded.begin();i!=loaded.end();) {
        if(i->second.layout.count==5) i=loaded.erase(i); else ++i;
    }
    return loaded.emplace(tag,read(folder+"/"+layout.name+".xqt",tag)).first->second;
}
Byte Store::at(const Position& pos) {
    const auto m=material(pos);
    if(m.id<0) return invalid;
    if(pages) return pages->at(folder,pos,m);
    const auto& entry=get(m.id);
    const int i=entry.layout.index(pos,m.swap);
    return unsigned(i)<entry.data.size()?entry.data[i]:invalid;
}
bool Store::reusable(const Position& pos,const std::vector<StepRecord>& history) {
    if(history.empty())return true;
    if(!pages)return false;
    const auto m=material(pos);
    if(m.id<0 || (pos.own[0]|pos.own[1]).count()!=5)return false;
    try {
        const auto current=pages->at(folder,pos,m,true);
        int bound=current&rankMask;
        if(!bound || bound>nonCaptureLimit)return false;
        std::size_t prefix=history.size();
        // The bound already includes the forced loop. If we are part way
        // through it, charge the bound at its first demonstrated vertex.
        if(current&cycleFlag) while(prefix) {
            const auto& step=history[prefix-1];
            const int previous=pages->at(folder,step.before,m,true);
            if(!(previous&cycleFlag))break;
            const auto value=at(step.before);
            const auto all=orderedMoves(step.before);
            const auto k=unsigned(value-(value<ruleLoss?ruleWin:ruleLoss));
            if(!special(value) || k>=all.size() || !(all[k]==step.move))break;
            bound=previous&rankMask;
            if(!bound || bound>nonCaptureLimit)return false;
            --prefix;
        }
        if(prefix+bound>nonCaptureLimit)return false;
        // Non-cycle states are visited at most once, in strictly decreasing
        // order. A loop vertex can be visited repeatedly, so even a single
        // earlier occurrence at its rank or below could change the bans.
        for(std::size_t i=0;i<prefix;++i) {
            const auto& past=history[i].before;
            const int mark=pages->at(folder,past,m,true);
            const int d=mark&rankMask;
            // Another vertex of a reachable loop can have a higher entry
            // cost than the one that the current strategy actually reaches.
            if(mark&cycleFlag) {if(d<=bound+cycleSpread)return false;continue;}
            if(d>bound)continue;
            for(std::size_t j=i+1;j<prefix;++j) {
                const auto& other=history[j].before;
                if(other.hash!=past.hash || other.turn!=past.turn || other.cells!=past.cells)continue;
                if(d || distance(at(past))<bound)return false;
                break;
            }
        }
        return true;
    } catch(const std::exception&) {return false;}
}
std::optional<Result> Store::probe(const Position& pos,const std::vector<StepRecord>& history,const std::vector<Move>& bans) {
    if(folder.empty() || !pos.attackingPieces || !bans.empty() || history.size()>=nonCaptureLimit) return {};
    try {
        const auto root=at(pos);
        if(!proven(root) || history.size()+distance(root)>nonCaptureLimit) return {};
        if(special(root)) {
            if(!history.empty() && (!reusable(pos,history) || !repetitionBans(pos,history).empty() ||
               adjudicateRepetition(pos,history)!=Repetition::none))return {};
            const auto list=orderedMoves(pos);
            const int index=root-(root<ruleLoss?ruleWin:ruleLoss);
            if(unsigned(index)>=list.size()) return {};
            return Result{list[index],outcome(root),0};
        }
        // A future third occurrence can contain two old diagrams. For a draw,
        // both players must have broken pressure since the most recent such
        // pair began. A decisive line strictly decreases its conversion rank,
        // so only a lower-ranked diagram could interfere before a capture.
        int latest=-1;
        for(int i=int(history.size())-1;i>=0;--i) {
            const auto& past=history[i].before;
            const bool current=past.hash==pos.hash && past.cells==pos.cells && past.turn==pos.turn;
            bool doubled=current;
            for(int j=i+1;j<int(history.size());++j) {
                const auto& next=history[j].before;
                if(next.hash!=past.hash || next.turn!=past.turn || next.cells!=past.cells) continue;
                if(current) return {}; // The game may already have ended.
                doubled=true;break;
            }
            if(!doubled) continue;
            if(drawing(root)) {if(latest<0) latest=i;}
            else {
                const auto previous=at(past);
                if(!previous || (distance(previous)>0 && distance(previous)<distance(root))) return {};
            }
        }
        if(latest>=0 && !bothStoppedPressure(history,latest)) return {};
        if(!history.empty() && !repetitionBans(pos,history).empty()) return {};
        Position child=pos;
        Move best;
        int rank=256;
        for(const auto move:orderedMoves(pos)) {
            const int capture=child.make(move);
            const auto value=at(child);
            child.undo(move,capture);
            if(!proven(value) || (!capture && special(value)) || outcome(value)!=-outcome(root)) continue;
            if(!drawing(root)) {
                if((capture?1:distance(value)+1)!=distance(root)) continue;
                best=move;
                break;
            }
            const int cost=capture?-1:value-draw;
            if(cost<rank) {best=move;rank=cost;}
        }
        if(best.from>=0) return Result{best,outcome(root),distance(root)};
    } catch(const std::exception&) { return {}; }
    return {};
}

namespace {
// Only a position seen twice can produce a third visit on a strictly
// decreasing line. Each player's own non-loss certificate can be used once
// that player has interrupted pressure since the latest pair began. The
// opponent's break is checked separately before claiming a draw.
struct Window {
    int pair=-1, minimum=nonCaptureLimit+1;
    std::array<bool,2> stopped{{true,true}};
    void add(Store& store,const Position& p,const std::vector<StepRecord>& history) {
        const int previous=pair;
        for(int i=int(history.size())-1;i>=0;--i) {
            const auto& old=history[i].before;
            if(old.hash!=p.hash || old.cells!=p.cells || old.turn!=p.turn) continue;
            const int d=distance(store.at(p));
            if(d) minimum=std::min(minimum,d);
            pair=std::max(pair,i);
            break;
        }
        if(pair>previous) {
            for(int c:{0,1}) stopped[c]=stoppedPressure(history,pair,c);
        } else if(!stopped[1-p.turn] && !p.check(p.turn)) {
            // Retaining an existing attack need not be a new chase. With a
            // real history we can check the actual victim identities, unlike
            // the offline pressure rank which has to cover all predecessors.
            stopped[1-p.turn]=!hasChaseTarget(p,1-p.turn) || stoppedPressure(history,pair,1-p.turn);
        }
    }
};

enum class Verdict { uncertain, no, yes };
struct RuleSearch {
    Store& store;
    int visited=0;
    static constexpr int budget=2048;
    // Can the mover force at least target (0 for a draw, 1 for a win)?
    // At an OR node a single refutation of the opponent's complementary
    // threshold suffices. A negative answer needs *every* legal reply.
    Verdict test(const Position& p,std::vector<StepRecord>& line,Window window,int target,int depth,Move* root=nullptr) {
        if(visited>=budget) return Verdict::uncertain;
        ++visited;
        const auto v=store.at(p);
        if(!v) return Verdict::uncertain;
        if(v==loss) return Verdict::no;
        const auto drawResult=target?Verdict::no:Verdict::yes;
        if(!p.attackingPieces) return drawResult;
        const bool terminal=line.size()>=nonCaptureLimit ||
            (line.size()>=8 && adjudicateRepetition(p,line)==Repetition::draw);
        // A ban may remove the final legal move even at the proof horizon.
        // Decide mobility first in that case. A clock draw comes second.
        const auto bans=window.pair>=0 && line.size()>=7 && !window.stopped[p.turn]
            ? repetitionBans(p,line) : std::vector<Move>{};
        if(!terminal && !root && bans.empty()) {
            if(v<draw && distance(v)<=window.minimum) {
                if(line.size()+distance(v)<=nonCaptureLimit) return winning(v)?Verdict::yes:Verdict::no;
                // The clock can interrupt a forced win but cannot turn the
                // same decreasing strategy into a loss.
                if(!target && winning(v)) return Verdict::yes;
                if(target && losing(v)) return Verdict::no;
            }
            // A rule-only win/loss is a one-sided bound with prior history.
            if(v>=draw) {
                if(!target && window.stopped[p.turn] && safeForMover(v)) return Verdict::yes;
                if(target && window.stopped[1-p.turn] && safeForOther(v)) return Verdict::no;
            }
        }
        if(!depth && !terminal && bans.empty()) return Verdict::uncertain;
        auto moves=p.legal();
        for(const auto ban:bans) moves.erase(std::remove(moves.begin(),moves.end(),ban),moves.end());
        if(moves.empty()) return Verdict::no;
        if(terminal) return drawResult;
        if(!depth) return Verdict::uncertain;
        if(root && window.stopped[1-p.turn] && v>=draw && target && safeForOther(v)) return Verdict::no;
        std::stable_partition(moves.begin(),moves.end(),[&](Move m){return p.cells[m.to]!=0;});
        // The stored move is a useful witness to try, never an answer with
        // this history. Keep it only if it survives today's repetition bans.
        if(v>=ruleWin && v<ruleLoss) {
            const auto ordered=orderedMoves(p);
            const auto i=unsigned(v-ruleWin);
            if(i<ordered.size()) {
                const auto preferred=std::find(moves.begin(),moves.end(),ordered[i]);
                if(preferred!=moves.end()) std::rotate(moves.begin(),preferred,preferred+1);
            }
        }
        if(root) *root=moves.front();
        bool partial=false;
        for(const auto m:moves) {
            Position q=p;
            auto reply=Verdict::uncertain;
            if(q.make(m)) {
                // Every capture enters a fresh, smaller class. No previous
                // move, no-capture count or repetition ban survives it.
                const Byte value=store.at(q);
                if(proven(value)) reply=outcome(value)>=1-target?Verdict::yes:Verdict::no;
            } else {
                line.push_back({p,m});
                Window next=window;
                next.add(store,q,line);
                reply=test(q,line,next,1-target,depth-1);
                line.pop_back();
            }
            if(reply==Verdict::no) {
                if(root) *root=m;
                return Verdict::yes;
            }
            if(reply==Verdict::uncertain) partial=true;
            if(visited>=budget) return Verdict::uncertain;
        }
        return partial?Verdict::uncertain:Verdict::no;
    }
    // Recheck an existing clean-root strategy in the actual game, including
    // all defending moves. A one-sided bound can lead directly to such a
    // strategy. Do not spend a deep pass on arbitrary unknown moves.
    std::optional<Checked> replayPolicy(const Position& p,std::vector<StepRecord>& line,Window window,Byte v) {
        const int depth=nonCaptureLimit-int(line.size());
        if(special(v)) {
            const bool win=v<ruleLoss;
            Move move;
            if(test(p,line,window,win?1:0,depth,&move)==(win?Verdict::yes:Verdict::no))
                return Checked{move,win?1:-1,visited};
        } else if(v==moverSafe) {
            for(const auto move:p.legal()) {
                if(p.cells[move.to]) continue;
                Position q=p;q.make(move);
                const auto child=store.at(q);
                if(child<ruleLoss || child>=ruleEnd) continue;
                line.push_back({p,move});
                auto next=window;next.add(store,q,line);
                const auto result=test(q,line,next,0,depth-1);
                line.pop_back();
                if(result==Verdict::no) return Checked{move,1,visited};
                if(visited>=budget) break;
            }
        }
        return {};
    }
};
}
std::optional<Checked> Store::prove(const Position& p,const std::vector<StepRecord>& history) {
    if(folder.empty() || !p.attackingPieces || history.size()>=nonCaptureLimit || !p.hasLegalMove() ||
       !repetitionBans(p,history).empty() || adjudicateRepetition(p,history)!=Repetition::none) return {};
    try {
        const Byte root=at(p);
        if(!root) return {};
        RuleSearch search{*this};
        Window window;
        std::vector<StepRecord> line;
        line.reserve(nonCaptureLimit);
        for(std::size_t i=0;i<history.size();++i) {
            line.push_back(history[i]);
            window.add(*this,i+1<history.size()?history[i+1].before:p,line);
        }
        Verdict wins=Verdict::uncertain,holds=Verdict::uncertain;
        Move winMove,holdMove;
        for(int depth:{1,2,3,4,6,8,10,12,16,24,40,60}) {
            if(depth==2 && line.size()+2<nonCaptureLimit) {
                if(auto result=search.replayPolicy(p,line,window,root)) return result;
            }
            if(wins==Verdict::uncertain) wins=search.test(p,line,window,1,depth,&winMove);
            if(wins==Verdict::yes) return Checked{winMove,1,search.visited};
            if(holds==Verdict::uncertain) holds=search.test(p,line,window,0,depth,&holdMove);
            if(holds==Verdict::no) return Checked{holdMove,-1,search.visited};
            if(wins==Verdict::no && holds==Verdict::yes) return Checked{holdMove,0,search.visited};
            if(search.visited>=RuleSearch::budget || line.size()+depth>=nonCaptureLimit) break;
        }
    } catch(const std::exception&) { return {}; }
    return {};
}
}
