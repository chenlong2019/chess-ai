#include "xiangqi.hpp"
#include "endgame.hpp"
#include "nnue.hpp"
#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
using namespace xiangqi;
namespace {
Result searchWithRootGraph(const Position& position,Options& options,bool useGraph) {
    using Clock=std::chrono::steady_clock;
    using Ms=std::chrono::milliseconds;
    if(useGraph && !options.stats && (position.own[0]|position.own[1]).count()<=4) {
        // Invalid limits must take the same validation path as ordinary search.
        if(options.depth<1 || options.depth>64 || options.milliseconds<1 ||
           options.threads<1 || options.threads>32) return search(position,options);
        const auto start=Clock::now();
        const auto budget=options.milliseconds;
        const int slice=std::max(1,int(std::int64_t(budget)*7/10));
        {
            EndgameSolver solver;
            if(auto solved=solver.solve(position,options.reversibleHistory,options.banned,slice)) {
                const int sign=(solved->score>0)-(solved->score<0);
                std::cerr<<"endgame-proof distance "<<(sign?std::to_string(solved->distance):"none")<<'\n';
                return {solved->move,sign*(998999-std::min(95,solved->distance)),0,solved->positions,1};
            }
        }
        const auto used=std::chrono::duration_cast<Ms>(Clock::now()-start).count();
        options.milliseconds=std::max(1,budget-int(used));
    }
    return search(position,options);
}

EvalWeights readWeights(const std::string& file) {
    std::ifstream in(file);
    if(!in) throw std::invalid_argument("cannot open weights file: "+file);
    std::string line,version,extra;
    std::getline(in,line);
    std::istringstream header(line);
    if(!(header>>version) || version!="xiangqi-eval-v1" || header>>extra)
        throw std::invalid_argument("expected xiangqi-eval-v1 weights");
    EvalWeights weights{};
    std::array<bool,evalFeatureCount> seen{};
    while(std::getline(in,line)) {
        std::istringstream row(line);
        std::string name;
        if(!(row>>name)) continue;
        const auto it=std::find(evalFeatureNames.begin(),evalFeatureNames.end(),name);
        if(it==evalFeatureNames.end()) throw std::invalid_argument("unknown weight: "+name);
        const auto i=it-evalFeatureNames.begin();
        if(seen[i] || !(row>>weights[i]) || !std::isfinite(weights[i]) ||
           std::abs(weights[i])>maxEvalWeight || row>>extra)
            throw std::invalid_argument("duplicate or invalid weight: "+name);
        seen[i]=true;
    }
    if(in.bad() || std::find(seen.begin(),seen.end(),false)!=seen.end())
        throw std::invalid_argument("incomplete weights file");
    return weights;
}

void printFeatures(bool forNnue,const NnueModel* nnue) {
    if(!forNnue) {
        std::cout<<"base";
        for(const char* name:evalFeatureNames) std::cout<<'\t'<<name;
        std::cout<<'\n';
    }
    std::string line;
    int number=0;
    while(std::getline(std::cin,line)) {
        ++number;
        std::istringstream row(line);
        std::string board,turn,extra;
        if(!(row>>board>>turn) || (turn!="red" && turn!="black") || row>>extra)
            throw std::invalid_argument("expected BOARD red|black at line "+std::to_string(number));
        const auto pos=Position::parse(board=="start"?initial:board,turn=="black");
        if(forNnue) {
            std::cout<<pos.base<<'\t'<<pos.evaluate();
            if(nnue) std::cout<<'\t'<<NnueAccumulator(*nnue,pos).evaluate(pos);
        } else {
            const auto sample=pos.evalSample();
            std::cout<<sample.base;
            for(int n:sample.features) std::cout<<'\t'<<n;
        }
        std::cout<<'\n';
    }
    if(std::cin.bad()) throw std::runtime_error("could not read feature input");
}
}
int main(int argc,char** argv) {
    try {
        std::string command=argc>1?argv[1]:"help";
        if(command=="help" || command=="--help") {
            std::cout<<"chess-cpp legal|eval|hash|perft|search [start|BOARD] [red|black] [depth] [ms] [threads] [--play XYXY] [--ban XYXY] [--history HEX] [--quiet-plies 0..60] [--profile]\n"
                     <<"search accepts --reversible BOARD,SIDE,MOVES (concatenated XYXY moves; - for none), --no-exchange-probe, --no-root-graph\n"
                     <<"eval and search accept --weights FILE or --nnue FILE\n"
                     <<"features and nnue-features [--nnue FILE] read BOARD red|black lines from stdin\n";
            return 0;
        }
        if(command=="features" || command=="nnue-features") {
            std::shared_ptr<const NnueModel> nnue;
            if(command=="nnue-features" && argc==4 && std::string(argv[2])=="--nnue") nnue=NnueModel::load(argv[3]);
            else if(argc!=2) throw std::invalid_argument("expected features or nnue-features [--nnue FILE]");
            printFeatures(command=="nnue-features",nnue.get());
            return 0;
        }
        std::string board=argc>2?argv[2]:"start", sideName=argc>3?argv[3]:"red";
        if(sideName!="red" && sideName!="black") throw std::invalid_argument("invalid side");
        Position p=Position::parse(board=="start"?initial:board,sideName=="black");
        if(command=="legal") { for(auto m:p.legal()) std::cout<<m.code()<<' '; std::cout<<'\n'; }
        else if(command=="eval") {
            if(argc<=4) std::cout<<p.evaluate()<<'\n';
            else if(argc==6 && std::string(argv[4])=="--weights")
                std::cout<<p.evalSample().weighted(readWeights(argv[5]))<<'\n';
            else if(argc==6 && std::string(argv[4])=="--nnue") {
                const auto model=NnueModel::load(argv[5]);
                std::cout<<NnueAccumulator(*model,p).evaluate(p)<<'\n';
            } else throw std::invalid_argument("eval expects [--weights FILE | --nnue FILE]");
        }
        else if(command=="hash") std::cout<<std::hex<<p.hash<<'\n';
        else if(command=="perft") {
            int d=argc>4?std::stoi(argv[4]):3;
            if(d<0 || d>8) throw std::invalid_argument("perft depth must be 0..8");
            std::cout<<perft(p,d)<<'\n';
        } else if(command=="search") {
            QStats stats;
            Options o;
            const char* skipGraph=std::getenv("CHESS_CPP_SKIP_ROOT_GRAPH");
            bool modelSet=false,clockSet=false,rootGraph=!skipGraph || std::string(skipGraph)!="1";
            std::string suffix;
            std::vector<Move> continuation;
            if(argc>4) o.depth=std::stoi(argv[4]);
            if(argc>5) o.milliseconds=std::stoi(argv[5]);
            if(argc>6) o.threads=std::stoi(argv[6]);
            for(int i=7;i<argc;i+=2) {
                if(std::string(argv[i])=="--profile") { o.stats=&stats; --i; continue; }
                if(std::string(argv[i])=="--no-exchange-probe") { o.exchangeProbe=false; --i; continue; }
                if(std::string(argv[i])=="--no-root-graph") { rootGraph=false; --i; continue; }
                if(i+1>=argc) throw std::invalid_argument("missing option value");
                std::string flag=argv[i],arg=argv[i+1];
                if(flag=="--history") o.history.push_back(std::stoull(arg,nullptr,16));
                else if(flag=="--reversible" && suffix.empty() && !arg.empty()) suffix=arg;
                else if(flag=="--quiet-plies" && !clockSet) {
                    if(arg.empty() || arg.find_first_not_of("0123456789")!=arg.npos)
                        throw std::invalid_argument("quiet plies must be 0..60");
                    o.quietPlies=std::stoi(arg);
                    if(o.quietPlies>nonCaptureLimit) throw std::invalid_argument("quiet plies must be 0..60");
                    clockSet=true;
                }
                else if(flag=="--weights" && !modelSet) { o.weights=readWeights(arg); modelSet=true; }
                else if(flag=="--nnue" && !modelSet) { o.nnue=NnueModel::load(arg); modelSet=true; }
                else if(flag=="--ban" || flag=="--play") {
                    if(arg.size()!=4 || arg.find_first_not_of("0123456789")!=arg.npos || arg[0]>'8' || arg[2]>'8') throw std::invalid_argument("invalid move");
                    (flag=="--play"?continuation:o.banned).push_back({arg[0]-'0'+9*(arg[1]-'0'),arg[2]-'0'+9*(arg[3]-'0')});
                } else throw std::invalid_argument("unknown option");
            }
            bool completeHistory=!suffix.empty() || (o.history.empty() && o.quietPlies==0);
            if(!suffix.empty()) {
                if(!continuation.empty()) throw std::invalid_argument("--reversible and --play cannot be combined");
                std::istringstream fields(suffix);
                std::string origin,first,moves;
                if(!std::getline(fields,origin,',') || !std::getline(fields,first,',') ||
                   (first!="red" && first!="black") || !std::getline(fields,moves) || moves.empty())
                    throw std::invalid_argument("expected --reversible BOARD,SIDE,MOVES");
                o.reversibleHistory=reversibleHistory(Position::parse(origin,first=="black"),p,moves);
                const int length=static_cast<int>(o.reversibleHistory.size());
                if(clockSet && o.quietPlies!=length) throw std::invalid_argument("quiet clock mismatch");
                o.quietPlies=length;
            } else if(!continuation.empty()) {
                o=replay(p,continuation,o);
                // Replay clears the suffix on every capture. A capture therefore
                // also removes uncertainty from a legacy clock or hash prefix.
                completeHistory|=o.reversibleHistory.size()<continuation.size();
            }
            auto start=std::chrono::steady_clock::now();
            auto r=searchWithRootGraph(p,o,rootGraph && completeHistory);
            auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-start).count();
            std::cout<<"bestmove "<<r.best.code()<<" score "<<r.score<<" depth "<<r.depth<<" nodes "<<r.nodes<<" ms "<<ms<<" threads "<<r.workers<<'\n';
            if(o.stats) std::cout<<"qnodes "<<stats.nodes<<" capture_lists "<<stats.captureLists
                <<" legal_captures "<<stats.captures<<" stand_pat_cuts "<<stats.standPatCuts
                <<" unused_captures "<<stats.unusedCaptures<<" capture_ns "<<stats.captureNs
                <<" stand_pat_capture_ns "<<stats.unusedCaptureNs<<" qeval_calls "<<stats.evalCalls
                <<" qeval_ns "<<stats.evalNs<<" qeval_hits "<<stats.evalHits
                <<" multi_move_lists "<<stats.multiMoveLists<<" sorted_lists "<<stats.sortedLists
                <<" beta_cutoffs "<<stats.betaCutoffs<<" first_move_cutoffs "<<stats.firstMoveCutoffs
                <<" mate_distance_cutoffs "<<stats.mateDistanceCutoffs
                <<" exchange_seeds "<<stats.exchangeSeeds<<" exchange_ms "<<stats.exchangeMs
                <<" exchange_lookups "<<stats.exchangeLookups<<" exchange_hits "<<stats.exchangeHits
                <<" legal_move_queries "<<stats.legalMoveQueries<<" legal_move_cache_hits "<<stats.legalMoveCacheHits
                <<" legal_move_history_checks "<<stats.legalMoveHistoryChecks<<'\n';
        } else throw std::invalid_argument("unknown command");
    } catch(const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
}
