#include "xiangqi.hpp"
#include "endgame.hpp"
#include "nnue.hpp"
#include "diagnostics_report.hpp"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
using namespace xiangqi;
namespace {
Result searchWithRootGraph(const Position& position,Options& options,bool useGraph,
                           cli::GraphObservation* graph) {
    using Clock=std::chrono::steady_clock;
    using Ms=std::chrono::milliseconds;
    if(useGraph && !options.fixedDepth && !options.stats && (position.own[0]|position.own[1]).count()<=4) {
        // Invalid limits must take the same validation path as ordinary search.
        if(options.depth<1 || options.depth>64 || options.milliseconds<1 ||
           options.threads<1 || options.threads>32) return search(position,options);
        const auto start=Clock::now();
        const auto budget=options.milliseconds;
        const int slice=std::max(1,int(std::int64_t(budget)*7/10));
        if(graph) graph->attempted=true;
        {
            EndgameSolver solver;
            if(auto solved=solver.solve(position,options.reversibleHistory,options.banned,slice)) {
                const int sign=(solved->score>0)-(solved->score<0);
                if(graph) {
                    graph->solved=true;
                    graph->positions=solved->positions;
                    graph->elapsedUs=std::chrono::duration_cast<std::chrono::microseconds>(Clock::now()-start).count();
                }
                std::cerr<<"endgame-proof distance "<<(sign?std::to_string(solved->distance):"none")<<'\n';
                return {solved->move,sign*(998999-std::min(95,solved->distance)),0,solved->positions,1};
            }
        }
        const auto used=std::chrono::duration_cast<Ms>(Clock::now()-start).count();
        if(graph) graph->elapsedUs=std::chrono::duration_cast<std::chrono::microseconds>(Clock::now()-start).count();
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

void printFeatures(bool forNnue,const NnueModel* nnue,bool searchScore) {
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
            if(nnue) {
                const NnueAccumulator accumulator(*nnue,pos);
                std::cout<<'\t'<<(searchScore ? accumulator.searchScore(pos) : accumulator.evaluate(pos));
            }
        } else {
            const auto sample=pos.evalSample();
            std::cout<<sample.base;
            for(int n:sample.features) std::cout<<'\t'<<n;
        }
        std::cout<<'\n';
    }
    if(std::cin.bad()) throw std::runtime_error("could not read feature input");
}
int searchCommand(int argc,char**argv,GamePlan* plan=nullptr) {
    std::string board=argc>2?argv[2]:"start",sideName=argc>3?argv[3]:"red";
    if(sideName!="red" && sideName!="black") throw std::invalid_argument("invalid side");
    Position p=Position::parse(board=="start"?initial:board,sideName=="black");
    QStats stats;
    Options o;
    std::unique_ptr<SearchDiagnostics> diagnostic;
    cli::ReportRequest report;
    report.persistent=plan!=nullptr;
    o.plan=plan;
    if(const char* stable=std::getenv("CHESS_CPP_STABLE_ROOT"))
        o.setGameplayPreset(std::string(stable)!="0");
    const char* skipGraph=std::getenv("CHESS_CPP_SKIP_ROOT_GRAPH");
    bool modelSet=false,clockSet=false,rootGraph=!skipGraph || std::string(skipGraph)!="1";
    std::string suffix;
    std::vector<Move> continuation;
    if(argc>4) o.depth=std::stoi(argv[4]);
    if(argc>5) o.milliseconds=std::stoi(argv[5]);
    if(argc>6) o.threads=std::stoi(argv[6]);
    for(int i=7;i<argc;i+=2) {
        if(std::string(argv[i])=="--profile") { o.stats=&stats; --i; continue; }
        if(std::string(argv[i])=="--fixed-depth") { o.fixedDepth=true; --i; continue; }
        if(std::string(argv[i])=="--no-exchange-probe") { o.exchangeProbe=false; --i; continue; }
        if(std::string(argv[i])=="--no-aspiration") { o.aspiration=false; --i; continue; }
        if(std::string(argv[i])=="--no-root-graph") { rootGraph=false; --i; continue; }
        if(std::string(argv[i])=="--fresh-table") { o.freshTable=true; o.plan=nullptr; --i; continue; }
        if(i+1>=argc) throw std::invalid_argument("missing option value");
        std::string flag=argv[i],arg=argv[i+1];
        if(flag=="--diagnostics" || flag=="--diagnostics-table") {
            if(diagnostic || (arg!="lite" && arg!="deep"))
                throw std::invalid_argument("select one diagnostics mode: lite or deep");
            diagnostic=std::make_unique<SearchDiagnostics>();
            diagnostic->deep=arg=="deep";
            o.diagnostics=diagnostic.get();
            report.table=flag=="--diagnostics-table";
        }
        else if(flag=="--experiment-id") report.experimentId=arg;
        else if(flag=="--run-id") report.runId=arg;
        else if(flag=="--position-id") report.positionId=arg;
        else if(flag=="--nodes") {
            if(arg.empty() || arg.find_first_not_of("0123456789")!=arg.npos)
                throw std::invalid_argument("--nodes expects a positive integer");
            o.nodeLimit=std::stoull(arg);
            if(!o.nodeLimit) throw std::invalid_argument("--nodes expects a positive integer");
            o.fixedDepth=true;
        }
        else if(flag=="--root-verification" || flag=="--adaptive-verification" || flag=="--forward-pruning" ||
           flag=="--threat-ordering" || flag=="--cycle-search" || flag=="--tactical-verification" ||
           flag=="--singular-extension" || flag=="--root-heuristics" ||
           flag=="--opportunities" || flag=="--conversion" || flag=="--carry-pv" ||
           flag=="--pvs" || flag=="--lmr" || flag=="--nmp" || flag=="--tt") {
            if(arg!="0" && arg!="1") throw std::invalid_argument(flag+" expects 0 or 1");
            const bool enabled=arg=="1";
            if(flag=="--root-verification") { o.rootVerification=enabled; o.explicitRootVerification=true; }
            else if(flag=="--adaptive-verification") o.adaptiveVerification=enabled;
            else if(flag=="--threat-ordering") o.threatOrdering=enabled;
            else if(flag=="--cycle-search") o.cycleSearch=enabled;
            else if(flag=="--tactical-verification") o.tacticalVerification=enabled;
            else if(flag=="--forward-pruning") o.forwardPruning=enabled;
            else if(flag=="--singular-extension") o.singularExtension=enabled;
            else if(flag=="--root-heuristics") o.rootHeuristics=enabled;
            else if(flag=="--opportunities") o.opportunities=enabled;
            else if(flag=="--conversion") o.conversion=enabled;
            else if(flag=="--carry-pv") o.carryPv=enabled;
            else if(flag=="--pvs") o.pvs=enabled;
            else if(flag=="--lmr") o.lmr=enabled;
            else if(flag=="--nmp") o.nmp=enabled;
            else o.tt=enabled;
        }
        else if(flag=="--history") o.history.push_back(std::stoull(arg,nullptr,16));
        else if(flag=="--endgame-hint") o.endgameHint=parseMove(arg);
        else if(flag=="--reversible" && suffix.empty() && !arg.empty()) suffix=arg;
        else if(flag=="--quiet-plies" && !clockSet) {
            if(arg.empty() || arg.find_first_not_of("0123456789")!=arg.npos)
                throw std::invalid_argument("quiet plies must be 0..60");
            o.quietPlies=std::stoi(arg);
            if(o.quietPlies>nonCaptureLimit) throw std::invalid_argument("quiet plies must be 0..60");
            clockSet=true;
        }
        else if(flag=="--weights" && !modelSet) { o.weights=readWeights(arg); o.explicitWeights=true; modelSet=true; report.modelPath=arg; }
        else if(flag=="--nnue" && !modelSet) { o.nnue=NnueModel::load(arg); modelSet=true; report.modelPath=arg; }
        else if(flag=="--ban" || flag=="--play") {
            if(arg.size()!=4 || arg.find_first_not_of("0123456789")!=arg.npos || arg[0]>'8' || arg[2]>'8') throw std::invalid_argument("invalid move");
            (flag=="--play"?continuation:o.banned).push_back({arg[0]-'0'+9*(arg[1]-'0'),arg[2]-'0'+9*(arg[3]-'0')});
        } else throw std::invalid_argument("unknown option");
    }
    if(o.stats && diagnostic) throw std::invalid_argument("choose --profile or --diagnostics");
    // Keep diagnostics and gameplay in agreement about the short-budget guard.
    if(o.rootVerification && !o.explicitRootVerification && !o.fixedDepth &&
       !diagnostic && !o.stats && o.milliseconds<verificationMinBudgetMs) o.rootVerification=false;
    if(o.nodeLimit && o.threads!=1) throw std::invalid_argument("--nodes requires one thread");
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
    report.milliseconds=o.milliseconds;
    report.rootGraph=rootGraph;
    report.completeHistory=completeHistory;
    auto start=std::chrono::steady_clock::now();
    auto r=searchWithRootGraph(p,o,rootGraph && completeHistory,diagnostic ? &report.graph : nullptr);
    const auto elapsed=std::chrono::steady_clock::now()-start;
    if(diagnostic) {
        cli::writeReport(std::cout,report,p,o,r,*diagnostic,
                         std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count());
        return 0;
    }
    const auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(elapsed).count();
    std::cout<<"bestmove "<<r.best.code()<<" score "<<r.score<<" depth "<<r.depth<<" nodes "<<r.nodes<<" ms "<<ms<<" threads "<<r.workers;
    if(o.fixedDepth) std::cout<<" proven "<<r.proven;
    double ebf=0;
    if(o.stats && r.depth>=3) {
        const auto recent=stats.iterationNodes[r.depth-2];
        if(recent) ebf=std::sqrt(double(stats.iterationNodes[r.depth])/double(recent));
    }
    if(o.stats) std::cout<<" seldepth "<<r.seldepth<<" nps "<<(ms?r.nodes*1000/std::max<std::uint64_t>(1,ms):0)
        <<" ebf "<<ebf;
    std::cout<<'\n';
    if(o.stats) std::cout<<"qnodes "<<stats.nodes<<" capture_lists "<<stats.captureLists
        <<" legal_captures "<<stats.captures<<" stand_pat_cuts "<<stats.standPatCuts
        <<" unused_captures "<<stats.unusedCaptures<<" capture_ns "<<stats.captureNs
        <<" stand_pat_capture_ns "<<stats.unusedCaptureNs<<" qeval_calls "<<stats.evalCalls
        <<" qeval_ns "<<stats.evalNs<<" qeval_hits "<<stats.evalHits
        <<" multi_move_lists "<<stats.multiMoveLists<<" sorted_lists "<<stats.sortedLists
        <<" beta_cutoffs "<<stats.betaCutoffs<<" first_move_cutoffs "<<stats.firstMoveCutoffs
        <<" mate_distance_cutoffs "<<stats.mateDistanceCutoffs
        <<" tt_probes "<<stats.ttProbes<<" tt_hits "<<stats.ttHits
        <<" tt_rule_misses "<<stats.ttRuleMisses<<" tt_cutoffs "<<stats.ttCutoffs
        <<" see_calls "<<stats.seeCalls<<" see_cuts "<<stats.seeCuts
        <<" see_ns "<<stats.seeNs<<" delta_prunes "<<stats.deltaPrunes
        <<" null_tries "<<stats.nullTries<<" null_cutoffs "<<stats.nullCutoffs
        <<" rfp_prunes "<<stats.reverseFutilityPrunes<<" razor_tries "<<stats.razorTries
        <<" razor_cuts "<<stats.razorCuts<<" futility_prunes "<<stats.futilityPrunes
        <<" lmp_prunes "<<stats.lmpPrunes
        <<" singular_tries "<<stats.singularTries<<" singular_extensions "<<stats.singularExtensions
        <<" main_expanded "<<stats.mainExpanded<<" lmr_trials "<<stats.lmrTrials
        <<" lmr_researches "<<stats.lmrResearches<<" pvs_trials "<<stats.pvsTrials
        <<" pvs_researches "<<stats.pvsResearches
        <<" tempo_penalties "<<stats.tempoPenalties<<" root_rechecks "<<stats.rootRechecks
        <<" root_recheck_nodes "<<stats.rootRecheckNodes
        <<" exchange_seeds "<<stats.exchangeSeeds<<" exchange_ms "<<stats.exchangeMs
        <<" exchange_lookups "<<stats.exchangeLookups<<" exchange_hits "<<stats.exchangeHits
        <<" legal_move_queries "<<stats.legalMoveQueries<<" legal_move_cache_hits "<<stats.legalMoveCacheHits
        <<" legal_move_history_checks "<<stats.legalMoveHistoryChecks<<'\n';
    return 0;
}

int serveCommand() {
    GamePlan plan;
    std::string line;
    while(std::getline(std::cin,line)) {
        if(line.empty()) continue;
        std::vector<std::string> words;
        std::string word;
        std::istringstream fields(line);
        while(std::getline(fields,word,'\t')) words.push_back(word);
        const std::string request=words.empty()?std::string{}:words.front();
        if(words.size()<2 || words[1]!="search") {
            std::cout<<"error\t"<<request<<"\tinvalid worker command\n"<<std::flush;
            continue;
        }
        std::vector<char*> args;
        args.reserve(words.size());
        for(auto& value:words) args.push_back(value.data());
        try {
            searchCommand(int(args.size()),args.data(),&plan);
            std::cout<<std::flush;
        } catch(const std::exception& error) {
            std::cout<<"error\t"<<request<<'\t'<<error.what()<<'\n'<<std::flush;
        }
    }
    return 0;
}

}
int main(int argc,char** argv) {
    try {
        std::string command=argc>1?argv[1]:"help";
        if(command=="help" || command=="--help") {
            std::cout<<"chess-cpp legal|eval|hash|perft|search [start|BOARD] [red|black] [depth] [ms] [threads] [--play XYXY] [--ban XYXY] [--history HEX] [--quiet-plies 0..60] [--profile]\n"
                     <<"search accepts --reversible BOARD,SIDE,MOVES (concatenated XYXY moves; - for none), --no-exchange-probe, --no-root-graph, --no-aspiration\n"
                     <<"--endgame-hint XYXY suggests a root move for ordering only\n"
                     <<"--fresh-table starts one search with an empty table and no carried game plan\n"
                     <<"search options --root-verification, --forward-pruning, --singular-extension and --root-heuristics take 0 or 1 and override the CHESS_CPP_STABLE_ROOT preset\n"
                     <<"--adaptive-verification 0|1 shares spare time with late root rechecks (experimental, default 0, classical single-thread timed searches only)\n"
                     <<"--threat-ordering, --cycle-search and --tactical-verification take 0 or 1 (experimental, default 0)\n"
                     <<"search accepts --fixed-depth (1..64); ignore MS and search to depth or a proven outcome\n"
                     <<"--opportunities, --conversion and --carry-pv take 0 or 1 for classical gameplay (carry requires serve)\n"
                     <<"--nodes N uses a fixed visit budget, ignores MS and requires one thread\n"
                     <<"--diagnostics lite|deep prints JSON; --diagnostics-table lite|deep prints a summary\n"
                     <<"--run-id ID --experiment-id ID --position-id ID label a diagnostic report\n"
                     <<"--pvs, --lmr, --nmp, --tt each accept 0 or 1 for controlled comparisons\n"
                     <<"bookcheck BOARD SIDE MOVE ORIGIN FIRST MOVES prints ok or skip (XYXY moves; - for none)\n"
                     <<"eval and search accept --weights FILE or --nnue FILE\n"
                     <<"eval BOARD SIDE --search-score prints the classical search evaluation\n"
                     <<"features and nnue-features [--nnue FILE [--search-score]] read BOARD red|black lines from stdin\n"
                     <<"serve reads tab-separated REQUEST search BOARD SIDE DEPTH MS THREADS OPTIONS from stdin\n";
            return 0;
        }
        if(command=="features" || command=="nnue-features") {
            std::shared_ptr<const NnueModel> nnue;
            bool searchScore=false;
            if(argc!=2) {
                searchScore=argc==5 && std::string(argv[4])=="--search-score";
                if(command!="nnue-features" || (argc!=4 && !searchScore) || std::string(argv[2])!="--nnue")
                    throw std::invalid_argument("expected features or nnue-features [--nnue FILE [--search-score]]");
                nnue=NnueModel::load(argv[3]);
            }
            printFeatures(command=="nnue-features",nnue.get(),searchScore);
            return 0;
        }
        if(command=="serve") return serveCommand();
        std::string board=argc>2?argv[2]:"start", sideName=argc>3?argv[3]:"red";
        if(sideName!="red" && sideName!="black") throw std::invalid_argument("invalid side");
        Position p=Position::parse(board=="start"?initial:board,sideName=="black");
        if(command=="legal") { for(auto m:p.legal()) std::cout<<m.code()<<' '; std::cout<<'\n'; }
        else if(command=="bookcheck") {
            if(argc!=8) throw std::invalid_argument("expected bookcheck BOARD SIDE MOVE ORIGIN FIRST MOVES");
            const std::string origin=argv[5],first=argv[6],moves=argv[7];
            if(first!="red" && first!="black") throw std::invalid_argument("invalid first side");
            if(moves.empty()) throw std::invalid_argument("empty history requires -");
            const auto move=parseMove(argv[4]);
            const auto history=reversibleHistory(Position::parse(origin=="start"?initial:origin,first=="black"),p,moves);
            std::cout<<(bookMoveAllowed(p,move,history)?"ok":"skip")<<'\n';
        }
        else if(command=="eval") {
            if(argc<=4) std::cout<<p.evaluate()<<'\n';
            else if(argc==5 && std::string(argv[4])=="--search-score")
                std::cout<<p.searchScore()<<'\n';
            else if(argc==6 && std::string(argv[4])=="--weights")
                std::cout<<p.evalSample().weighted(readWeights(argv[5]))<<'\n';
            else if(argc==6 && std::string(argv[4])=="--nnue") {
                const auto model=NnueModel::load(argv[5]);
                std::cout<<NnueAccumulator(*model,p).evaluate(p)<<'\n';
            } else throw std::invalid_argument("eval expects [--search-score | --weights FILE | --nnue FILE]");
        }
        else if(command=="hash") std::cout<<std::hex<<p.hash<<'\n';
        else if(command=="perft") {
            int d=argc>4?std::stoi(argv[4]):3;
            if(d<0 || d>8) throw std::invalid_argument("perft depth must be 0..8");
            std::cout<<perft(p,d)<<'\n';
        } else if(command=="search") return searchCommand(argc,argv);
        else throw std::invalid_argument("unknown command");
    } catch(const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
}
