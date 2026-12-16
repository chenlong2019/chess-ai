// Offline, deterministic material-by-material retrograde analysis. No search
// scores, game records, timeouts or sampled moves enter the table.
#include "tablebase.hpp"
#include "tablebase_cycles.hpp"
#include "tablebase_review.hpp"
#include "endgame.hpp"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <deque>
#include <filesystem>
#include <future>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <vector>

using namespace xiangqi;
using namespace xiangqi::tb;
namespace fs=std::filesystem;
namespace {
using Clock=std::chrono::steady_clock;
constexpr Byte inf=255;
struct Safety {
    // u: own pressure moves before a break. v: the previous mover's bound,
    // including the edge just taken, maximised over all our possible replies.
    Byte u=inf, v=inf;
    Byte us:1, them:1, pressure:1, layer:5;
    Safety():us(1),them(1),pressure(0),layer(0) {}
};
struct Counts {
    std::uint64_t valid=0,wins=0,losses=0,draws=0,pending=0,edges=0,rules=0,ranked=0,cycles=0;
    std::uint32_t rankChecksum=0;
    int maxDistance=0,maxRank=0;
};
class Builder {
    using List=std::vector<int>;
    Store& smaller;
    const Layout& layout;
    Bytes& values;
    std::vector<Move> moves;
    std::vector<Safety> safety;
    Bytes ranks;
    int proofWorkers;
    int sweeps=0;
    bool largeResidual=false;
    [[noreturn]] void fail(int id,const std::string& what) const {
        throw std::logic_error(layout.name+" ["+std::to_string(id)+"] "+what);
    }
    // Generate reverse noncaptures geometrically. Invalid parent slots were
    // removed in the forward pass (including previous-player check). Any legal
    // child already guarantees that the move left the mover's general safe.
    template<class Visit> void predecessors(int id,Visit visit) const {
        const int mover=1-id%2;
        Squares sq{};
        layout.decode(id,sq);
        Bitboard occupied;
        for(int i=0;i<layout.count;++i) occupied.set(sq[i]);
        const bool centred=sq[0]%9==4 && sq[1]%9==4;
        const auto& g=geometry();
        for(int i=0;i<layout.count;++i) {
            const int code=layout.codes[i],k=kind(code),to=sq[i];
            if(side(code)!=mover) continue;
            auto emit=[&](int from) {
                if(occupied.has(from)) return;
                sq[i]=from;
                const bool reflect=mirror(sq[0],sq[1]);
                // If both generals lie on the centre file, we keep both
                // reflections. Only the canonical parent reaches this child.
                if(!centred || !reflect) {
                    const int parent=layout.encode(sq,mover,reflect);
                    if(parent>=0) visit(parent);
                    // Moving a general off the centre file merges two children.
                    // Count both edges even when the parent is mirror-symmetric.
                    if(!centred && sq[0]%9==4 && sq[1]%9==4)
                        visit(layout.encode(sq,mover,true));
                }
                sq[i]=to;
            };
            if(k==1 || k==6) {
                for(const auto& ray:g.rays[to]) for(int from:ray) {
                    if(occupied.has(from)) break;
                    emit(from);
                }
            } else if(k==7) {
                const int from=to+(mover?-9:9);
                if(unsigned(from)<90) emit(from);
                if(mover?to/9>=5:to/9<=4) {
                    if(to%9) emit(to-1);
                    if(to%9<8) emit(to+1);
                }
            } else {
                for(const auto& step:g.steps[code][to]) {
                    // The horse leg is next to the *source*, unlike the eye
                    // of the elephant, which is symmetric in both directions.
                    const int block=k==2 ? step.to+to-step.block : step.block;
                    if(block<0 || !occupied.has(block)) emit(step.to);
                }
            }
        }
    }
    template<class Visit> void children(int id,Position& p,Visit visit) {
        p.legal(moves);
        for(auto move:moves) {
            const int taken=p.make(move);
            int child=-1;
            Byte value;
            if(taken) value=smaller.at(p);
            else {
                child=layout.index(p);
                if(child<0 || child>=layout.slots) fail(id,"noncapture outside class");
                value=values[child];
            }
            p.undo(move,taken);
            if(value==invalid) fail(id,"invalid child of "+move.code());
            visit(value,child);
        }
    }
    void decisive() {
        Bytes remaining(layout.slots);
        List wave,next;
        Position p;
        for(int id=0;id<layout.slots;++id) {
            if(!layout.position(id,p)) continue;
            p.legal(moves);
            if(moves.empty()) { values[id]=loss;wave.push_back(id);continue; }
            if(!p.attackingPieces) {values[id]=draw;continue;}
            values[id]=unknown;
            int count=int(moves.size());
            for(const auto m:moves) if(p.cells[m.to]) {
                const int cap=p.make(m);
                const auto v=smaller.at(p);
                p.undo(m,cap);
                if(!v) fail(id,"invalid captured class");
                // A capture resets both history and the 60-ply clock.
                if(outcome(v)<0) {values[id]=win+1;break;}
                if(outcome(v)>0) --count;
            }
            if(!count) values[id]=loss+1;
            remaining[id]=Byte(count);
            if(values[id]!=unknown) next.push_back(id);
        }
        // FIFO by distance to the next conversion. If all replies lose, the
        // last winning child determines the longest available resistance.
        for(int d=0;d<nonCaptureLimit;++d) {
            for(int child:wave) {
                const bool canWin=losing(values[child]);
                predecessors(child,[&](int parent) {
                    if(values[parent]!=unknown) return;
                    if(canWin || !--remaining[parent]) {
                        values[parent]=Byte((canWin?win:loss)+d+1);
                        next.push_back(parent);
                    }
                });
            }
            if(next.empty()) break;
            wave.swap(next);next.clear();
        }
    }
    static bool pressure(const Position& p) {
        if(p.check(p.turn)) return true;
        if(p.own[p.turn].count()==1) return false;
        return hasChaseTarget(p,1-p.turn);
    }
    // Two non-losing strategies are required for a draw. An unchecked cycle
    // left over by ordinary mate retrograde is NOT a draw certificate.
    void certify() {
        List residual;
        residual.reserve(std::count(values.begin(),values.end(),unknown));
        for(int id=0;id<layout.slots;++id) if(values[id]==unknown) residual.push_back(id);
        if(residual.empty()) return;
        safety.resize(layout.slots);
        Position p;
        for(int id:residual) {
            layout.position(id,p);
            safety[id].pressure=pressure(p);
        }
        // Greatest fixed point of safe regions, with an inner attractor to a
        // quiet break. A strategy can give checks or chase, but the number of
        // consecutive such moves strictly decreases, against every reply.
        bool removed;
        int lastLayer=0;
        do {
            removed=false;
            for(int id:residual) {
                auto& s=safety[id];
                s.u=inf;s.v=(!s.pressure && s.them)?0:inf;
            }
            bool changed;
            do {
                ++sweeps;
                changed=false;
                for(int id:residual) {
                    auto& s=safety[id];
                    if((!s.us || s.u!=inf) && (!s.them || s.v!=inf)) continue;
                    layout.position(id,p);
                    int best=inf,worst=0;
                    children(id,p,[&](Byte v,int child) {
                        const bool internal=child>=0 && v==unknown;
                        const int ours=internal ? safety[child].v : safeForOther(v)?0:inf;
                        const int theirs=internal ? safety[child].u : safeForMover(v)?0:inf;
                        best=std::min(best,ours);worst=std::max(worst,theirs);
                    });
                    if(s.us && s.u==inf && best<inf) { s.u=Byte(best);changed=true; }
                    if(s.them && s.v==inf && worst<maxDraw-draw) { s.v=Byte(1+worst);changed=true; }
                }
            } while(changed);
            // A quiet break may reset the pressure rank, never the obligation
            // to survive every subsequent reply. Propagate unsafe exits before
            // looking for further pressure-only cycles in the smaller region.
            std::deque<int> queue;
            // Distance from a forced pressure component is useful as an
            // ordering hint only. Saturating this five-bit field is harmless.
            int layer=std::min(31,lastLayer+1);
            auto enqueue=[&](int item) {
                safety[item<0?~item:item].layer=Byte(layer);
                lastLayer=std::max(lastLayer,layer);
                queue.push_back(item);
            };
            for(int id:residual) {
                auto& s=safety[id];
                if(s.us && s.u==inf) { s.us=false;enqueue(id); }
                if(s.them && s.v==inf) { s.them=false;enqueue(~id); }
            }
            for(int id:residual) {
                auto& s=safety[id];
                if(!s.them || s.pressure) continue;
                layout.position(id,p);
                children(id,p,[&](Byte v,int child) {
                    if(s.them && !(child>=0 && v==unknown ? safety[child].us : safeForMover(v))) {
                        s.them=false;enqueue(~id);
                    }
                });
            }
            removed=!queue.empty();
            while(!queue.empty()) {
                const int item=queue.front();queue.pop_front();
                layer=std::min(31,1+safety[item<0?~item:item].layer);
                predecessors(item>=0?item:~item,[&](int parent) {
                    if(values[parent]!=unknown) return;
                    auto& s=safety[parent];
                    if(item>=0) {
                        if(s.them) {s.them=false;enqueue(~parent);}
                    } else if(s.us) {
                        bool escape=false;
                        layout.position(parent,p);
                        children(parent,p,[&](Byte v,int child) {
                            escape|=child>=0 && v==unknown ? safety[child].them : safeForOther(v);
                        });
                        if(!escape) {s.us=false;enqueue(parent);}
                    }
                });
            }
        } while(removed);
        std::size_t uncertain=0;
        for(int id:residual) {
            const auto& s=safety[id];
            values[id]=s.us ? (s.them?Byte(draw+s.v):moverSafe) : s.them?otherSafe:unknown;
            uncertain+=!s.us || !s.them;
        }
        largeResidual=layout.count==5 && uncertain>50000;
    }
    // A lone horse, for example, may survive only by perpetual checks in
    // the ordinary graph. Prove such components against actual repetition
    // bans. Until the first conversion every earlier node in this search is
    // outside the decreasing-distance graph, so an exit into it cannot repeat.
    int force(Position& p,int winner,std::vector<StepRecord>& line,int left,int& attempts,
              Store& captures,bool paired) const {
        if(left==0 || --attempts<0) return -1;
        const bool ours=p.turn==winner;
        const auto list=orderedMoves(p);
        // No reversible two-ply cycle exists. The earliest third visit is
        // after eight plies, so avoid constructing sets until then.
        const auto bans=paired && line.size()>=7 ? repetitionBans(p,line) : std::vector<Move>{};
        int chosen=-1;
        std::vector<std::pair<int,int>> choices;
        for(int i=0;i<int(list.size());++i) {
            const auto m=list[i];
            if(std::find(bans.begin(),bans.end(),m)!=bans.end()) continue;
            Position next=p;
            const bool capture=next.make(m)!=0;
            const int child=capture?-1:layout.index(next);
            const auto v=capture?captures.at(next):values[child];
            if(capture || v<ruleWin) {
                const bool proves=outcome(v)==(ours?-1:1) && (capture || line.size()+1+distance(v)<=nonCaptureLimit);
                if(ours && proves) return i;
                if(!ours && !proves) return -1;
                if(!ours && (chosen<0 || !capture)) chosen=i;
                continue;
            }
            // Do not use a clean-root rule certificate as a leaf within a
            // reversible sequence. Re-prove the entire continuation instead.
            if(ours && !safeForOther(v)) continue;
            if(!ours && !safeForMover(v)) return -1;
            const int layer=safety[child].layer;
            choices.emplace_back(ours?layer:-layer,i);
        }
        std::sort(choices.begin(),choices.end());
        for(const auto& choice:choices) {
            const int i=choice.second;
            const auto m=list[i];
            Position next=p;
            next.make(m);
            line.push_back({p,m});
            // Until one diagram occurs twice there can be no repetition ban
            // or threefold draw. A hash match here only enables the full test.
            bool nextPaired=paired;
            if(!paired) for(int j=int(line.size())-4;j>=0;j-=2)
                if(line[j].before.hash==next.hash) { nextPaired=true;break; }
            const bool proves=(!paired || line.size()<8 || adjudicateRepetition(next,line)!=Repetition::draw) &&
                              force(next,winner,line,left-1,attempts,captures,nextPaired)>=0;
            line.pop_back();
            if(attempts<0) return -1;
            if(ours && proves) return i;
            if(!ours && !proves) return -1;
            chosen=i;
        }
        if(!ours && chosen<0) return 0; // No legal reply after bans.
        return ours?-1:chosen;
    }
    Byte ruleProof(int id,bool us,Store& captures) const {
        Position p;
        layout.position(id,p);
        std::vector<StepRecord> line;
        line.reserve(nonCaptureLimit);
        for(int limit:{10,20,40,60}) {
            if(largeResidual && limit<nonCaptureLimit) continue;
            int attempts=layout.count<=4?20000:largeResidual?128:500;
            const int k=force(p,us?p.turn:1-p.turn,line,limit,attempts,captures,false);
            if(k>=0 && k<40) return Byte((us?ruleWin:ruleLoss)+k);
        }
        return us?moverSafe:otherSafe;
    }
    // A whole group may be forced into a repetition ban. Prove such groups
    // before spending the individual search budget on remaining positions.
    void cyclePass(bool compare) {
        if(layout.count!=5 || !std::any_of(values.begin(),values.end(),[](Byte v){return v==otherSafe || special(v);}))return;
        CycleProof proof(smaller,layout,values);
        proof.run([&](int id,auto visit){predecessors(id,visit);});
        for(int id=0;id<layout.slots;++id)if(proof.rank[id]) {
            if(compare && proof.policy[id]!=values[id])fail(id,"cycle policy mismatch");
            values[id]=proof.policy[id];
        }
        if(std::any_of(proof.rank.begin(),proof.rank.end(),[](Byte v){return v!=0;})) ranks=std::move(proof.rank);
    }
    void rulePass(bool verify) {
        const auto wanted=[&](Byte v) {return verify?special(v):v==moverSafe || v==otherSafe;};
        if(safety.empty() || std::none_of(values.begin(),values.end(),wanted)) return;
        auto range=[&](int begin,int end,Store& captures,Bytes& output) {
            for(int i=begin;i<end;++i) {
                const auto v=values[i];
                if(!wanted(v) || (!ranks.empty() && ranks[i])) continue;
                const auto proved=ruleProof(i,verify?v<ruleLoss:v==moverSafe,captures);
                if(verify) {
                    if(proved!=v) fail(i,"invalid repetition certificate");
                } else output[i]=proved;
            }
        };
        if(proofWorkers==1 || layout.count<5) {
            range(0,layout.slots,smaller,values);
            return;
        }
        // Work on a read-only snapshot of the safety levels. A successful
        // clean-root result must never become a shortcut in another proof.
        // Each worker has its own cache of the smaller capture classes.
        Bytes output;
        if(!verify) output=values;
        std::atomic<int> next{0};
        std::vector<std::future<void>> tasks;
        constexpr int batch=4096;
        for(int worker=0;worker<proofWorkers;++worker) tasks.push_back(std::async(std::launch::async,[&] {
            Store captures=smaller;
            for(;;) {
                const int begin=next.fetch_add(batch,std::memory_order_relaxed);
                if(begin>=layout.slots) break;
                range(begin,std::min(begin+batch,layout.slots),captures,output);
            }
        }));
        for(auto& task:tasks) task.get();
        if(!verify) values.swap(output);
    }
public:
    Builder(Store& sub,Entry& table,int workers):smaller(sub),layout(table.layout),values(table.data),proofWorkers(workers) {}
    void solve() {
        decisive();certify();
        cyclePass(false);
        // Budget exhaustion leaves a one-sided certificate inaccessible to play.
        rulePass(false);
    }
    // Independent forward pass: check every legal edge, every extremum, and
    // the witness that the draw policy breaks pressure before it may cycle.
    const Bytes& bounds() const {return ranks;}
    Counts verify(bool upgrade=false) {
        Counts counts;
        Position p;
        if(safety.empty() && std::any_of(values.begin(),values.end(),[](auto v){return v>=draw;})) {
            // Reconstruct the auxiliary one-sided ranks from a saved file.
            // They are intentionally not required by the mobile lookup.
            const auto original=values;
            for(int id=0;id<layout.slots;++id) if(values[id]>=draw && layout.position(id,p) && p.attackingPieces)
                values[id]=unknown;
            certify();
            for(int id=0;id<layout.slots;++id) {
                const auto v=original[id];
                if(values[id]!=(special(v)?(v<ruleLoss?moverSafe:otherSafe):v)) fail(id,"inconsistent safety proof");
            }
            values=original;
            cyclePass(!upgrade);
        }
        rulePass(true);
        if(!ranks.empty())counts.rankChecksum=checksum(ranks);
        for(int id=0;id<layout.slots;++id) {
            const Byte v=values[id];
            if(!layout.position(id,p)) {
                if(v!=invalid) fail(id,"unexpected result on illegal diagram");
                continue;
            }
            if(!v || layout.index(p)!=id) fail(id,"invalid slot or round trip");
            ++counts.valid;
            if(special(v)) ++counts.rules;
            if(!ranks.empty() && ranks[id]) {
                if(!special(v))fail(id,"rank without a policy");
                ++counts.ranked;
                if(ranks[id]&cycleFlag)++counts.cycles;
            }
            if(outcome(v)<0) ++counts.losses;
            else if(outcome(v)>0) ++counts.wins;
            else if(drawing(v)) ++counts.draws;
            else if(v==moverSafe || v==otherSafe || v==unknown) ++counts.pending;
            else fail(id,"invalid result code");
            counts.maxDistance=std::max(counts.maxDistance,distance(v));
            if(drawing(v)) counts.maxRank=std::max(counts.maxRank,v-draw);
            if(!p.attackingPieces) {
                if(v!=(p.hasLegalMove()?draw:loss)) fail(id,"insufficient material");
                continue;
            }
            int fastest=inf,slowest=0,choice=inf,minRank=inf,maxRank=0;
            bool everyWin=true,allSafe=true;
            children(id,p,[&](Byte x,int child) {
                ++counts.edges;
                const int dt=child<0?1:distance(x)+1;
                if(losing(x) || (child<0 && outcome(x)<0)) fastest=std::min(fastest,dt);
                if(winning(x) || (child<0 && outcome(x)>0)) slowest=std::max(slowest,dt);
                else everyWin=false;
                allSafe&=safeForMover(x);
                if(drawing(x)) choice=std::min(choice,child<0?0:x-draw);
                if(v>=draw) {
                    const bool internal=child>=0 && x>=draw;
                    const int us=internal?safety[child].v:safeForOther(x)?0:inf;
                    const int them=internal?safety[child].u:safeForMover(x)?0:inf;
                    minRank=std::min(minRank,us);maxRank=std::max(maxRank,them);
                }
            });
            const int expected=fastest<=nonCaptureLimit?win+fastest:
                (everyWin && slowest<=nonCaptureLimit)?loss+slowest:unknown;
            if((v<draw || expected!=unknown) && v!=expected)
                fail(id,"distance extremum mismatch "+std::to_string(v)+" vs "+std::to_string(expected));
            if(v>=draw) {
                const auto& s=safety[id];
                if(s.us!=safeForMover(v) || s.them!=safeForOther(v)) fail(id,"inconsistent non-loss certificate");
                if(s.us && (s.u==inf || minRank>s.u)) fail(id,"no admissible draw strategy");
                if(s.them && (s.v==inf || maxRank==inf || (pressure(p)?s.v<=maxRank:s.v!=0)))
                    fail(id,"invalid pressure rank");
                if(drawing(v) && (!allSafe || choice==inf || s.v!=v-draw)) fail(id,"missing non-loss witness");
            }
        }
        return counts;
    }
    int passes() const { return sweeps; }
};
void describe(const Entry& t,const Counts& c,long long ms,int passes) {
    std::cout<<"{\"name\":\""<<t.layout.name<<"\",\"id\":"<<t.layout.id<<",\"pieces\":"<<t.layout.count
        <<",\"slots\":"<<t.layout.slots<<",\"valid\":"<<c.valid<<",\"wins\":"<<c.wins<<",\"losses\":"<<c.losses
        <<",\"draws\":"<<c.draws<<",\"pending\":"<<c.pending<<",\"rules\":"<<c.rules<<",\"edges\":"<<c.edges<<",\"distance\":"<<c.maxDistance
        <<",\"ranked\":"<<c.ranked<<",\"cycles\":"<<c.cycles<<",\"rankChecksum\":"<<c.rankChecksum
        <<",\"rank\":"<<c.maxRank<<",\"passes\":"<<passes<<",\"checksum\":"<<checksum(t.data)<<",\"ms\":"<<ms<<"}"<<std::endl;
}
}
#ifdef _WIN32
int wmain(int argc,wchar_t** raw) {
#else
int main(int argc,char** raw) {
#endif
    try {
        std::vector<std::string> argv;
        for(int i=0;i<argc;++i) argv.push_back(fs::path(raw[i]).u8string());
        if(argc<2) throw std::invalid_argument("chess-tablebase list [--horse-guards] | build/upgrade/verify DIR [class ...] | probe DIR | review DIR NODES");
        const std::string op=argv[1];
        std::vector<Layout> all;
        const bool guards=op=="list" && argc==3 && argv[2]=="--horse-guards";
        // Keep the ordinary catalog and its pack/release jobs unchanged.
        const int firstSize=guards?6:2;
        const int lastSize=op=="list" && !guards?5:maxTablePieces;
        for(int n=firstSize;n<=lastSize;++n) for(int id:classes(n)) all.emplace_back(id);
        if(op=="list") {
            for(const auto& l:all) std::cout<<l.name<<' '<<l.id<<' '<<l.count<<' '<<l.slots<<'\n';
            return 0;
        }
        if(argc<3) throw std::invalid_argument("missing table directory");
        const std::string dir=argv[2];
        Store store(dir,op=="probe");
        if(op=="probe" || op=="review") {
            int reviewNodes=0;
            if(op=="review") {
                if(argc!=4 || argv[3].empty() || argv[3].find_first_not_of("0123456789")!=std::string::npos ||
                   (reviewNodes=std::stoi(argv[3]))<1 || reviewNodes>16000000)
                    throw std::invalid_argument("review needs 1..16000000 nodes");
            }
            std::string line;
            while(std::getline(std::cin,line)) {
                try {
                    std::istringstream in(line);
                    std::string board,origin,sequence,code;int turn,first;
                    if(!(in>>board>>turn>>origin>>first>>sequence) || unsigned(turn)>1 || unsigned(first)>1)
                        throw std::invalid_argument("invalid request");
                    Position p=Position::parse(board,turn);
                    auto history=reversibleHistory(Position::parse(origin,first),p,sequence);
                    if(reviewNodes) {
                        if(in>>code) throw std::invalid_argument("review takes no hints or bans");
                        const auto result=Review(store,reviewNodes).solve(p,history);
                        if(!result) std::cout<<"miss"<<std::endl;
                        else std::cout<<"win "<<result->best.code()<<' '<<result->outcome<<' '<<result->nodes<<' '<<result->trace<<std::endl;
                        continue;
                    }
                    std::vector<Move> bans;
                    std::optional<Move> hint;
                    bool prove=false;
                    while(in>>code) {
                        if(code.compare(0,5,"hint=")==0) hint=parseMove(code.substr(5));
                        else if(code=="prove") prove=true;
                        else bans.push_back(parseMove(code));
                    }
                    auto info=store.probe(p,history,bans);
                    if(info) std::cout<<"ok "<<info->move.code()<<' '<<info->outcome<<' '<<info->distance<<std::endl;
                    else {
                        const auto check=prove && bans.empty()?store.prove(p,history):std::nullopt;
                        if(check) std::cout<<"proof "<<check->move.code()<<' '<<check->outcome<<' '<<check->nodes<<std::endl;
                        else if(hint && bans.empty() && bookMoveAllowed(p,*hint,history)) std::cout<<"hint "<<hint->code()<<std::endl;
                        else std::cout<<"miss"<<std::endl;
                    }
                } catch(const std::exception& e) {std::cout<<"error "<<e.what()<<std::endl;}
            }
            return 0;
        }
        if(op!="build" && op!="verify" && op!="upgrade") throw std::invalid_argument("invalid command");
        if(op=="build") fs::create_directories(fs::u8path(dir));
        int workers=1;
        std::vector<std::string> targets;
        for(int i=3;i<argc;++i) {
            if(argv[i]!="--proof-workers") { targets.push_back(argv[i]);continue; }
            if(++i>=argc || argv[i].size()!=1 || argv[i][0]<'1' || argv[i][0]>'8')
                throw std::invalid_argument("--proof-workers must be 1..8");
            workers=argv[i][0]-'0';
        }
        for(const auto& name:targets) if(std::none_of(all.begin(),all.end(),[&](const Layout& l){return l.name==name;}))
            throw std::invalid_argument("invalid material "+name);
        for(const auto& l:all) {
            if(targets.empty() ? l.count>4 : std::find(targets.begin(),targets.end(),l.name)==targets.end()) continue;
            const auto file=dir+"/"+l.name+".xqt";
            const auto aux=dir+"/"+l.name+".xqr";
            const auto start=Clock::now();
            auto t=op=="build" ? Entry{l,Bytes(l.slots)} : read(file,l.id);
            Builder builder(store,t,workers);
            if(op=="build") builder.solve();
            const auto counts=builder.verify(op=="upgrade");
            const auto& ranks=builder.bounds();
            if(op=="verify") {
                if(!ranks.empty() && readRanks(aux,t)!=ranks)throw std::runtime_error("invalid rank payload: "+aux);
                if(ranks.empty() && fs::exists(fs::u8path(aux)))throw std::runtime_error("unexpected rank file: "+aux);
            } else if(op=="build" || !ranks.empty()) {
                save(file+".tmp",t);
                if(!ranks.empty()) {
                    saveRanks(aux+".tmp",t,ranks);
                    fs::rename(fs::u8path(aux+".tmp"),fs::u8path(aux));
                }
                fs::rename(fs::u8path(file+".tmp"),fs::u8path(file));
            }
            // A successful rebuild can retire a former set of rule bounds.
            // Do this only after the main file was successfully published.
            if(op!="verify" && ranks.empty() && fs::is_regular_file(fs::u8path(aux))) fs::remove(fs::u8path(aux));
            describe(t,counts,std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now()-start).count(),builder.passes());
        }
        return 0;
    } catch(const std::exception& e) { std::cerr<<e.what()<<std::endl;return 1; }
}
