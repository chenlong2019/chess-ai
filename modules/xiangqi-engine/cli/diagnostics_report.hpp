#pragma once
#include "search_diagnostics.hpp"
#include "eval_fingerprint.hpp"
#include "eval_phase.hpp"
#include "nnue.hpp"
#include <algorithm>
#include <chrono>
#include <cstring>
#include <cstdlib>
#include <iomanip>
#include <ostream>
#include <random>
#include <sstream>
#include <string_view>
#include <thread>
#include <type_traits>
#if (defined(__i386__) || defined(__x86_64__)) && defined(__GNUC__)
#include <cpuid.h>
#elif (defined(_M_IX86) || defined(_M_X64)) && defined(_MSC_VER)
#include <intrin.h>
#endif

namespace xiangqi::cli {
struct GraphObservation {
    bool attempted=false, solved=false;
    std::uint64_t positions=0, elapsedUs=0;
};
struct ReportRequest {
    std::string runId, experimentId, positionId, modelPath;
    bool persistent=false, table=false, rootGraph=false, completeHistory=false;
    int milliseconds=0;
    GraphObservation graph;
};

// The JSON encoder only runs after the search. User-provided labels and filenames
// can contain quotes, backslashes or control characters.
inline void jsonValue(std::ostream& out,std::string_view s) {
    static constexpr char hex[]="0123456789abcdef";
    out<<'"';
    for(unsigned char c:s) {
        if(c=='"' || c=='\\') out<<'\\'<<char(c);
        else if(c<32) out<<"\\u00"<<hex[c/16]<<hex[c%16];
        else out<<char(c);
    }
    out<<'"';
}
inline void jsonValue(std::ostream& out,const char* s) {
    if(s) jsonValue(out,std::string_view(s)); else out<<"null";
}
inline void jsonValue(std::ostream& out,bool v) { out<<(v?"true":"false"); }
inline void jsonValue(std::ostream& out,std::nullptr_t) { out<<"null"; }
inline void jsonValue(std::ostream& out,Move m) { jsonValue(out,m.code()); }
template<class T,std::enable_if_t<std::is_arithmetic_v<T> && !std::is_same_v<T,bool>,int> =0>
void jsonValue(std::ostream& out,T value) { out<<value; }
template<class Range,class Emit>
void jsonArray(std::ostream& out,const Range& range,Emit emit) {
    out<<'[';
    bool first=true;
    for(const auto& item:range) {
        if(!first) out<<',';
        first=false;
        emit(item);
    }
    out<<']';
}
template<class T,std::size_t N>
void jsonValue(std::ostream& out,const std::array<T,N>& values) {
    jsonArray(out,values,[&](const auto& value){jsonValue(out,value);});
}
template<class T>
void jsonValue(std::ostream& out,const std::vector<T>& values) {
    jsonArray(out,values,[&](const auto& value){jsonValue(out,value);});
}
class JsonObject {
    std::ostream& out;
    bool first=true;
    void key(std::string_view name) {
        if(!first) out<<',';
        first=false;
        jsonValue(out,name);
        out<<':';
    }
public:
    explicit JsonObject(std::ostream& stream):out(stream) {out<<'{';}
    ~JsonObject() {out<<'}';}
    JsonObject(const JsonObject&)=delete;
    template<class T> void field(std::string_view name,const T& value) {
        key(name);
        jsonValue(out,value);
    }
    void ratio(const char* name,double numerator,double denominator) {
        if(denominator>0) field(name,numerator/denominator); else field(name,nullptr);
    }
    template<class F> void object(const char* name,F write) {
        key(name);
        JsonObject child(out);
        write(child);
    }
    template<class Range,class F> void objects(const char* name,const Range& rows,F write) {
        key(name);
        jsonArray(out,rows,[&](const auto& row){JsonObject item(out); write(item,row);});
    }
};

inline std::string makeRunId() {
    std::ostringstream s;
    std::random_device random;
    s<<std::hex<<std::chrono::system_clock::now().time_since_epoch().count()<<'-'<<random()<<'-'<<random();
    return s.str();
}
inline std::string hexId(std::uint64_t id) {
    std::ostringstream s;
    s<<std::setfill('0')<<std::setw(16)<<std::hex<<id;
    return s.str();
}
inline std::string boardString(const Position& p) {
    std::string board;
    for(int i=0;i<90;++i) {
        if(i && i%9==0) board+='/';
        board+="0123456789abcde"[p.cells[i]];
    }
    return board;
}
inline std::string historyId(const Options& o) {
    // Only hash the history for reporting. The engine continues using its full rule context.
    std::ostringstream keys;
    keys<<std::hex;
    for(auto h:o.history) keys<<h<<',';
    keys<<'/';
    for(const auto& record:o.reversibleHistory) keys<<record.before.hash<<':'<<record.move.code()<<',';
    const auto bytes=keys.str();
    return hexId(evalFingerprint(bytes.data(),bytes.size()));
}
inline bool deepCounter(std::string_view name) {
    static constexpr std::string_view names[]={
        "mainDepth","historySearches","historyCutoffs","lmrOriginalDepthSum","lmrReducedDepthSum","lmrMoveRankSum",
        "ttRuleKeyMatches","ttMoveAvailable","ttDepthInsufficient","ttBoundRejected","ttMoveUsedForOrdering",
        "ttMoveAbsentFromGenerated","ttMoveSearches","ttMoveCutoffs","ttStores","ttReplacements",
        "killerSearches","killerCutoffs","quietSearches","quietCutoffs","seeRecursionNodes",
        "pvsWithTtFirst","pvsResearchWithTtFirst","cutoffByRank","lmrByReduction","lmrByRank",
        "lmrRetryByRank","lmrRetryNodesByRank","pvsRetryByRank",
        "futilityPruneDepth","futilityPruneAlphaGap","reverseFutilityPruneDepth",
        "reverseFutilityPruneBetaGap","razorAttemptDepth","razorAttemptAlphaGap",
        "razorCutDepth","razorCutAlphaGap"
    };
    return std::find(std::begin(names),std::end(names),name)!=std::end(names);
}
inline void writeCounters(JsonObject& object,const SearchCounters& counters,bool deep) {
    counters.visitFields([&](std::string name,const auto& value) {
        if(!deep && deepCounter(name)) {
            object.field(name,nullptr);
            return;
        }
        if constexpr(std::is_arithmetic_v<std::decay_t<decltype(value)>>) {
            if(name.size()>2 && name.compare(name.size()-2,2,"Ns")==0) {
                name.replace(name.size()-2,2,"Us");
                if(deep) object.field(name,value/1000.); else object.field(name,nullptr);
                return;
            }
        }
        object.field(name,value);
    });
}
inline const char* nullableText(const std::string& s) { return s.empty() ? nullptr : s.c_str(); }
inline std::string processorName() {
    char name[49]{};
#if (defined(__i386__) || defined(__x86_64__)) && defined(__GNUC__)
    for(unsigned i=0;i<3;++i) {
        unsigned words[4];
        if(!__get_cpuid(0x80000002u+i,&words[0],&words[1],&words[2],&words[3])) break;
        std::memcpy(name+16*i,words,16);
    }
#elif (defined(_M_IX86) || defined(_M_X64)) && defined(_MSC_VER)
    int words[4];
    __cpuid(words,static_cast<int>(0x80000000u));
    if(static_cast<unsigned>(words[0])>=0x80000004u) for(int i=0;i<3;++i) {
        __cpuid(words,static_cast<int>(0x80000002u+i));
        std::memcpy(name+16*i,words,16);
    }
#endif
    std::string cpu(name);
    const auto first=cpu.find_first_not_of(' ');
    if(first!=cpu.npos) return cpu.substr(first,cpu.find_last_not_of(' ')-first+1);
    if(const char* env=std::getenv("PROCESSOR_IDENTIFIER")) return env;
    return {};
}
inline void writeBuild(JsonObject& j,bool deep) {
#ifdef XIANGQI_COMPILER
    j.field("compiler",XIANGQI_COMPILER);
#else
    j.field("compiler",nullptr);
#endif
#ifdef XIANGQI_BUILD_CONFIG
    j.field("configuration",XIANGQI_BUILD_CONFIG);
#else
    j.field("configuration",nullptr);
#endif
#if defined(__x86_64__) || defined(_M_X64)
    constexpr auto arch="x86_64";
#elif defined(__aarch64__) || defined(_M_ARM64)
    constexpr auto arch="arm64";
#elif defined(__i386__) || defined(_M_IX86)
    constexpr auto arch="x86";
#elif defined(__arm__) || defined(_M_ARM)
    constexpr auto arch="arm";
#else
    constexpr auto arch="unknown-architecture";
#endif
#ifdef XIANGQI_TARGET_OS
    j.field("target",std::string(XIANGQI_TARGET_OS)+"-"+arch);
#else
    j.field("target",arch);
#endif
    j.field("logicalProcessors",std::thread::hardware_concurrency());
    j.field("processor",nullableText(processorName()));
    j.field("profileMode",deep?"deep":"lite");
}
inline void writeConfig(JsonObject& j,const ReportRequest& req,const Options& o) {
    j.field("depth",o.depth); j.field("threads",o.threads); j.field("milliseconds",req.milliseconds);
    j.field("remainingMillisecondsAfterRootGraph",o.milliseconds);
    j.field("nodeLimit",o.nodeLimit); j.field("fixedDepth",o.fixedDepth);
    j.field("limitMode",o.nodeLimit?"nodes":o.fixedDepth?"depth":"time");
    j.field("ttEnabled",o.tt); j.field("pvsEnabled",o.pvs); j.field("lmrEnabled",o.lmr);
    j.field("nmpEnabled",o.nmp); j.field("aspiration",o.aspiration); j.field("rootVerification",o.rootVerification);
    j.field("adaptiveVerification",o.adaptiveVerification);
    j.field("threatOrdering",o.threatOrdering); j.field("cycleSearch",o.cycleSearch);
    j.field("tacticalVerification",o.tacticalVerification);
    j.field("forwardPruning",o.forwardPruning); j.field("singularExtension",o.singularExtension);
    j.field("rootHeuristics",o.rootHeuristics); j.field("exchangeProbe",o.exchangeProbe); j.field("rootGraph",req.rootGraph);
    j.field("quietPlies",o.quietPlies); j.field("completeHistory",req.completeHistory); j.field("banned",o.banned);
    j.field("historyHashes",o.history.size()); j.field("reversiblePlies",o.reversibleHistory.size());
    j.field("historyFingerprintFnv1a64",historyId(o));
    j.field("ttLifecycle",req.persistent?"shared-process":"fresh-process");
    j.field("evaluator",o.nnue?"nnue":(req.modelPath.empty()?"classical":"weights"));
    j.field("modelPath",nullableText(req.modelPath));
    if(o.nnue) {
        j.field("modelFormatVersion",o.nnue->formatVersion());
        j.field("modelFileFnv1a64",hexId(o.nnue->fingerprint()));
    } else if(!req.modelPath.empty()) {
        j.field("weightsFnv1a64",hexId(evalFingerprint(o.weights.data(),o.weights.size()*sizeof(double))));
    }
}

inline void writeIteration(JsonObject& j,const DiagnosticIteration& i,const DiagnosticIteration* prior,bool deep) {
    j.field("depth",i.depth); j.field("completed",i.completed); j.field("publishedDepth",i.publishedDepth);
    j.field("nodes",i.nodes); j.field("nodesDelta",i.nodesDelta); j.field("elapsedUs",i.elapsedUs);
    j.field("bestMove",i.bestMove); j.field("score",i.score); j.field("pv",i.pv);
    if(prior && i.completed) {
        j.field("bestMoveChanged",!(i.bestMove==prior->bestMove)); j.field("pvChanged",i.pv!=prior->pv);
    } else {
        j.field("bestMoveChanged",nullptr); j.field("pvChanged",nullptr);
    }
    j.object("aspiration",[&](auto& a) {
        a.field("attempts",i.attempts); a.field("failHigh",i.failHigh); a.field("failLow",i.failLow);
        a.field("research",i.research); a.field("fullWindowFallbacks",i.fallback);
        a.field("initialAlpha",i.initialAlpha); a.field("initialBeta",i.initialBeta);
        a.field("finalAlpha",i.finalAlpha); a.field("finalBeta",i.finalBeta);
        a.field("researchNodes",i.researchNodes);
        if(deep) a.field("researchUs",i.researchUs); else a.field("researchUs",nullptr);
    });
    j.object("rootVerification",[&](auto& v) {
        v.field("attempts",i.verifyAttempts); v.field("completed",i.verifyCompleted); v.field("skipped",i.verifySkipped);
        v.field("nodes",i.verifyNodes);
        constexpr const char* status[]={"none","skippedDepth","skippedTime","skippedBudget",
                                        "completed","partial","timeout","aborted"};
        v.field("status",status[static_cast<int>(i.verification)]);
        v.field("timedOut",i.verifyTimeout); v.field("parallel",i.parallelVerification);
        v.field("elapsedUs",i.verifyUs);
        if(i.verifyBudgetUs) v.field("budgetUs",i.verifyBudgetUs); else v.field("budgetUs",nullptr);
        if(i.verifyRemainingUs) {
            v.field("mainIterationUs",i.verifyMainUs); v.field("timeLeftUs",i.verifyRemainingUs);
            v.field("extended",i.verifyExtended);
        }
        if(i.challenger.from>=0) {
            v.field("previous",i.previousMove); v.field("challenger",i.challenger);
            v.field("mainLead",i.mainLead); v.field("forcing",i.forcingChallenge);
            if(i.captureUpperGap>=0) v.field("captureUpperGap",i.captureUpperGap);
            if(i.checkingIncumbent) v.field("checkingIncumbent",true);
            if(i.pairedEndgame) v.field("pairedEndgame",true);
            if(i.rookExchange) v.field("rookExchange",true);
            if(i.confirmCheckingLine) v.field("confirmCheckingLine",true);
        }
        if(i.verifyAttempts) {
            if(i.tacticalVerification) v.field("tactical",true);
            if(i.protectedReply.from>=0) v.field("protectedReply",i.protectedReply);
            v.field("previousDepth",i.oldDepth); v.field("challengerDepth",i.newDepth);
            if(i.verifyCompleted) {
                v.field("deferred",i.deferred);
                v.field("previousScore",i.previousScore); v.field("challengerScore",i.challengerScore);
            }
        }
    });
}
inline void writeRoot(JsonObject& j,const DiagnosticRoot& r) {
    j.field("move",r.move); j.field("depth",r.depth); j.field("attempt",r.attempt); j.field("rank",r.rank);
    j.field("alpha",r.alpha); j.field("beta",r.beta); j.field("completed",r.completed);
    if(r.completed) j.field("score",r.score); else j.field("score",nullptr);
    j.field("nodes",r.nodes); j.field("elapsedUs",r.elapsedUs);
}
inline void writeOrderingSample(JsonObject& j,const DiagnosticOrdering& ordering) {
    j.field("board",ordering.board); j.field("sideToMove",ordering.turn?"black":"red");
    j.field("depth",ordering.depth); j.field("ply",ordering.ply);
    int rank=0;
    j.objects("moves",ordering.moves,[&](auto& m,const DiagnosticOrderedMove& row) {
        m.field("move",row.move); m.field("searchOrderingRank",++rank); m.field("generatedRank",row.generatedRank);
        m.field("priority",row.priority); m.field("searched",row.searched); m.field("completed",row.completed);
        if(row.searched) {
            m.field("alpha",row.alpha); m.field("beta",row.beta); m.field("reduction",row.reduction);
        } else {
            m.field("alpha",nullptr); m.field("beta",nullptr); m.field("reduction",nullptr);
        }
        if(row.completed) m.field("score",row.score); else m.field("score",nullptr);
        m.field("nodes",row.nodes);
    });
}
inline void writeReport(std::ostream& out,const ReportRequest& req,const Position& p,const Options& o,
                        const Result& r,const SearchDiagnostics& d,std::uint64_t elapsedUs) {
    const auto& c=d.total;
    if(req.table) {
        out<<"mode\tbestmove\tscore\tdepth\tnodes\telapsed_us\n"<<(d.deep?"deep":"lite")
           <<'\t'<<r.best.code()<<'\t'<<r.score<<'\t'<<r.depth<<'\t'<<r.nodes<<'\t'<<elapsedUs
           <<"\nmechanism\tprobes\tresearches\tresearch_nodes\n"
           <<"PVS\t"<<c.pvsZeroWindowSearch<<'\t'<<c.pvsResearch<<'\t'<<c.pvsResearchNodes
           <<"\nLMR\t"<<c.lmrApplied<<'\t'<<c.lmrResearch<<'\t'<<c.lmrResearchNodes
           <<"\ndepth\tcompleted\tnodes_delta\tcumulative_us\tbestmove\n";
        for(const auto& i:d.iterations)
            out<<i.depth<<'\t'<<i.completed<<'\t'<<i.nodesDelta<<'\t'<<i.elapsedUs<<'\t'<<i.bestMove.code()<<'\n';
        return;
    }
    {
        JsonObject j(out);
        j.field("schemaVersion",1); j.field("runId",req.runId.empty()?makeRunId():req.runId);
        j.field("experimentId",nullableText(req.experimentId));
#ifdef XIANGQI_GIT_COMMIT
        j.field("engineVersion",XIANGQI_GIT_COMMIT[0]?XIANGQI_GIT_COMMIT:nullptr);
#else
        j.field("engineVersion",nullptr);
#endif
        j.object("build",[&](auto& build){writeBuild(build,d.deep);});
        j.object("position",[&](auto& pos){
            pos.field("id",nullableText(req.positionId)); pos.field("board",boardString(p));
            pos.field("sideToMove",p.turn?"black":"red");
            if(!o.nnue && !o.explicitWeights) pos.object("classicalPhase",[&](auto& phase) {
                const auto weights=classicalPhase(p);
                phase.field("opening",weights.opening);
                phase.field("middlegame",weights.middlegame());
                phase.field("endgame",weights.endgame);
                phase.field("scale",EvalPhase::full);
            });
        });
        j.object("config",[&](auto& config){writeConfig(config,req,o);});
        if(o.rootHeuristics && !o.nnue && !o.explicitWeights) j.object("strategy",[&](auto& s) {
            const auto& x=d.strategy;
            s.field("opportunitiesEnabled",o.opportunities); s.field("conversionEnabled",o.conversion);
            s.field("carryPvEnabled",o.carryPv && o.plan!=nullptr);
            s.field("linked",x.linked); s.field("ahead",x.ahead); s.field("pvPriority",x.pvPriority);
            s.field("previousPv",x.previousPv); s.field("focus",x.focus); s.field("taken",x.taken);
            s.field("opportunities",x.opportunities); s.field("retained",x.retained);
            s.field("lost",x.lost); s.field("atRisk",x.atRisk);
            s.field("exchanges",x.exchanges); s.field("restrictions",x.restrictions);
            s.field("advances",x.advances);
        });
        j.object("result",[&](auto& res) {
            res.field("bestMove",r.best); res.field("score",r.score); res.field("completedDepth",r.depth);
            res.field("seldepth",r.seldepth); res.field("workers",r.workers); res.field("nodes",r.nodes);
            res.field("elapsedUs",elapsedUs); res.field("elapsedMs",elapsedUs/1000.);
            res.ratio("nps",r.nodes*1.e6,elapsedUs); res.field("proven",r.proven || req.graph.solved);
            res.field("rootGraphSolved",req.graph.solved);
            std::vector<Move> pv;
            if(r.best.from>=0) pv.push_back(r.best);
            for(auto it=d.iterations.rbegin();it!=d.iterations.rend();++it) {
                if(it->completed && it->publishedDepth==r.depth && it->bestMove==r.best && !it->pv.empty()) {
                    pv=it->pv;
                    break;
                }
            }
            res.field("pv",pv);
            if(pv.empty()) res.field("pvSource",nullptr);
            else res.field("pvSource",req.graph.solved?"root graph move":
                           pv.size()==1?"published root move":"legal TT prefix from published root move");
        });
        j.object("nodes",[&](auto& n) {
            n.field("mainSearch",c.mainNodes); n.field("qsearch",c.qNodes); n.field("rootCalls",d.rootCalls);
            n.field("pv",c.pvNodes); n.field("nonPv",c.nonPvNodes); n.field("graphPositions",req.graph.positions);
            n.ratio("meanSearchedBranches",c.searchedMainMoves,c.expandedMain);
            // The clocks of parallel workers overlap. Subtract qsearch time from
            // wall time only when all visits belong to one sequential worker.
            if(d.deep && r.workers==1)
                n.ratio("mainNps",c.mainNodes*1.e6,elapsedUs-c.qsearchNs/1000.);
            else n.field("mainNps",nullptr);
        });
        j.object("counters",[&](auto& totals){writeCounters(totals,c,d.deep);});
        j.object("ordering",[&](auto& a) {
            a.ratio("firstMoveCutoffRate",c.firstMoveCutoffs,c.cutoffs);
            a.ratio("firstMoveSuccessRate",c.firstMoveCutoffs,c.expandedMain);
            a.ratio("averageCutoffRank",c.cutoffRankSum,c.cutoffs);
            a.ratio("ttMoveCutoffRate",c.ttMoveCutoffs,d.deep?c.ttMoveSearches:0);
            a.ratio("killerCutoffRate",c.killerCutoffs,d.deep?c.killerSearches:0);
            a.ratio("quietCutoffRate",c.quietCutoffs,d.deep?c.quietSearches:0);
        });
        j.object("tt",[&](auto& tt) {
            tt.field("keyMisses",c.ttProbes-c.ttKeyMatches);
            tt.ratio("keyHitRate",c.ttKeyMatches,c.ttProbes);
            tt.ratio("ruleHitRate",c.ttRuleKeyMatches,d.deep?c.ttProbes:0);
            tt.ratio("cutoffRate",c.ttCutoffs,c.ttProbes);
            tt.ratio("cutoffPerRuleHit",c.ttCutoffs,d.deep?c.ttRuleKeyMatches:0);
            tt.ratio("moveUsageRate",c.ttMoveUsedForOrdering,d.deep?c.ttMoveAvailable:0);
        });
        j.object("research",[&](auto& a) {
            a.ratio("pvsResearchRate",c.pvsResearch,c.pvsZeroWindowSearch); a.ratio("lmrResearchRate",c.lmrResearch,c.lmrApplied);
            a.field("pvsResearchNodes",c.pvsResearchNodes); a.field("lmrResearchNodes",c.lmrResearchNodes);
            std::uint64_t retries=0,retryNodes=0,verify=0,verifyNodes=0;
            for(const auto& i:d.iterations) {
                retries+=i.research; retryNodes+=i.researchNodes; verify+=i.verifyAttempts; verifyNodes+=i.verifyNodes;
            }
            a.field("aspirationResearch",retries); a.field("aspirationResearchNodes",retryNodes);
            a.field("rootVerificationAttempts",verify); a.field("rootVerificationNodes",verifyNodes);
            const auto final=std::find_if(d.iterations.rbegin(),d.iterations.rend(),
                                          [](const auto& i){return i.completed;});
            if(final!=d.iterations.rend())
                a.ratio("iterationOverhead",final->nodes-final->nodesDelta,final->nodesDelta);
            else a.field("iterationOverhead",nullptr);
        });
        j.object("endgame",[&](auto& e) {
            e.field("rootGraphAttempted",req.graph.attempted); e.field("rootGraphUs",req.graph.elapsedUs);
            e.field("exchangeSeeds",d.exchangeSeeds); e.field("exchangePrepareUs",d.exchangeUs);
        });
        const DiagnosticIteration* prior=nullptr;
        j.objects("iterations",d.iterations,[&](auto& item,const auto& i) {
            writeIteration(item,i,prior,d.deep);
            if(i.completed) prior=&i;
        });
        j.objects("workers",d.workers,[&](auto& w,const auto& worker) {
            w.field("id",worker.id); w.field("nodes",worker.nodes); w.field("seldepth",worker.seldepth);
            w.field("rootCalls",worker.rootCalls);
            w.object("counters",[&](auto& values){writeCounters(values,worker.counters,d.deep);});
            if(d.deep) w.objects("roots",worker.roots,writeRoot);
            if(d.deep && !worker.ordering.moves.empty())
                w.object("orderingSample",[&](auto& sample){writeOrderingSample(sample,worker.ordering);});
            else w.field("orderingSample",nullptr);
        });
    }
    out<<'\n';
}
} // namespace xiangqi::cli
