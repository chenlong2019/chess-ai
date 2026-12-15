#import "XQEngineBridge.h"
#include "../src/endgame.hpp"
#include "../src/nnue.hpp"
#include <algorithm>
#include <chrono>
#include <mutex>
#include <stdexcept>

using namespace xiangqi;
using Clock = std::chrono::steady_clock;

@implementation XQEngineBridge {
    std::unique_ptr<EndgameSolver> _solver;
    NSString *_nnuePath;
    std::shared_ptr<const NnueModel> _nnueModel;
    std::mutex _serial;
    GamePlan _plan; // Accessed only under _serial.
    std::atomic<NSInteger> _generation;
    std::mutex _requests;
    std::shared_ptr<std::atomic<bool>> _active;
}
- (instancetype)init {
    if ((self = [super init])) {
        _generation.store(0);
        _solver=std::make_unique<EndgameSolver>(true);
#ifdef XQ_BUNDLED_NNUE
        NSString *name = [NSString stringWithFormat:@"xiangqi-v%d", XQ_BUNDLED_NNUE];
        _nnuePath = [NSBundle.mainBundle pathForResource:name ofType:@"nnue"];
#endif
    }
    return self;
}
- (NSInteger)beginRequest {
    std::lock_guard<std::mutex> lock(_requests);
    if (_active) _active->store(true);
    return ++_generation;
}
- (void)cancelAll { [self beginRequest]; }
- (void)clearCache {
    std::lock_guard<std::mutex> lock(_serial);
    _solver.reset();
    _plan=GamePlan{};
}
- (void)cancelRequest:(NSInteger)request {
    std::lock_guard<std::mutex> lock(_requests);
    if (_generation.load() == request) {
        ++_generation;
        if (_active) _active->store(true);
    }
}
- (NSDictionary *)search:(NSDictionary *)input request:(NSInteger)request {
    std::lock_guard<std::mutex> serial(_serial);
    try {
        auto cancel = std::make_shared<std::atomic<bool>>(false);
        {
            std::lock_guard<std::mutex> lock(_requests);
            if (request != _generation.load()) return @{@"error":@"cancelled"};
            _active = cancel;
        }
        const auto start = Clock::now();
        auto elapsedSince = [](Clock::time_point since) {
            return int(std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now()-since).count());
        };
        const bool gameplaySearch = [input[@"gameplaySearch"] boolValue];
        int graphMs=0;
        Position p=Position::parse([input[@"board"] UTF8String], [input[@"black"] boolValue]);
        Options o;
        o.setGameplayPreset(true);
        const bool blindTest=[input[@"blindTest"] boolValue];
        if (blindTest) { o.exchangeProbe=false; o.freshTable=true; }
        else if (gameplaySearch) o.plan=&_plan;
        NSNumber *hintDepth=input[@"hintDepth"];
        if (hintDepth) {
            if (![hintDepth isKindOfClass:[NSNumber class]] || hintDepth.intValue<1 || hintDepth.intValue>64 ||
                hintDepth.doubleValue!=hintDepth.intValue) throw std::invalid_argument("invalid hint depth");
            o.fixedDepth=true;
            o.depth=hintDepth.intValue;
        }
        int budget=std::clamp([input[@"timeMs"] intValue],1,60000);
        int threadCount;
        if ([input[@"threads"] isKindOfClass:[NSString class]]) {
            const NSInteger cores=NSProcessInfo.processInfo.activeProcessorCount;
            threadCount=static_cast<int>(std::clamp<NSInteger>(cores-1,2,4));
        } else threadCount=[input[@"threads"] intValue];
        o.threads=blindTest ? 1 : std::clamp(threadCount,1,4);
        o.cancel=cancel.get();
        NSNumber *hint=input[@"endgameHint"];
        if (!blindTest && !hintDepth && hint) {
            if (![hint isKindOfClass:[NSNumber class]] || hint.intValue<0 || hint.intValue>=8100 ||
                hint.doubleValue!=hint.intValue) throw std::invalid_argument("invalid endgame hint");
            o.endgameHint={hint.intValue/90,hint.intValue%90};
        }
        for (NSNumber *key in input[@"banned"]) {
            int v=key.intValue;
            if(v<0 || v>=8100) throw std::invalid_argument("invalid banned move");
            o.banned.push_back({v/90,v%90});
        }
        for (NSString *h in input[@"history"]) o.history.push_back(std::stoull(h.UTF8String,nullptr,16));
        NSDictionary *suffix=input[@"reversible"];
        o.quietPlies=[input[@"quietPlies"] intValue];
        if (suffix) {
            if (![suffix isKindOfClass:[NSDictionary class]] || ![suffix[@"moves"] isKindOfClass:[NSArray class]] ||
                ![suffix[@"origin"] isKindOfClass:[NSString class]] ||
                (![suffix[@"first"] isEqual:@"red"] && ![suffix[@"first"] isEqual:@"black"]))
                throw std::invalid_argument("invalid reversible history");
            Position origin=Position::parse([suffix[@"origin"] UTF8String],[suffix[@"first"] isEqual:@"black"]);
            o.reversibleHistory=reversibleHistory(origin,p,[[suffix[@"moves"] componentsJoinedByString:@""] UTF8String]);
            const int count=static_cast<int>(o.reversibleHistory.size());
            if (input[@"quietPlies"] && o.quietPlies!=count) throw std::invalid_argument("quiet clock mismatch");
            o.quietPlies=count;
        }
        if (!blindTest && !o.fixedDepth && suffix && std::count_if(p.cells.begin(),p.cells.end(),[](int k){return k!=0;})<=5) {
            const auto graphStart=Clock::now();
            if (!_solver) _solver=std::make_unique<EndgameSolver>(true);
            auto graph=_solver->solve(p,o.reversibleHistory,o.banned,std::max(1,budget*7/10),cancel.get());
            graphMs=elapsedSince(graphStart);
            if (graph && !cancel->load()) {
                int score=((graph->score>0)-(graph->score<0))*(998999-std::min(graph->distance,95));
                return @{@"move":@(graph->move.code().c_str()),@"score":@(score),@"depth":@0,@"threads":@1,
                    @"elapsedMs":@(gameplaySearch ? graphMs : elapsedSince(start)),@"graph":@{@"distance":graph->score ? @(graph->distance) : NSNull.null,
                    @"positions":@(graph->positions),@"cached":@(graph->cached)}};
            }
        }
        if(cancel->load()) return @{@"error":@"cancelled"};
#ifdef XQ_BUNDLED_NNUE
        if (!_nnuePath) throw std::runtime_error("Bundled NNUE model missing");
        if (!_nnueModel) _nnueModel = NnueModel::load(_nnuePath.fileSystemRepresentation);
        o.nnue = _nnueModel;
#endif
        if (!o.fixedDepth) o.milliseconds=std::max(1,budget-(gameplaySearch ? graphMs : elapsedSince(start)));
        const auto searchStart=Clock::now();
        auto result=search(p,o);
        const int elapsedMs=gameplaySearch ? graphMs+elapsedSince(searchStart) : elapsedSince(start);
        if(cancel->load()) return @{@"error":@"cancelled"};
        NSMutableDictionary *response=[@{@"move":@(result.best.code().c_str()),@"score":@(result.score),@"depth":@(result.depth),
            @"threads":@(result.workers),@"elapsedMs":@(elapsedMs),@"nodes":@(result.nodes)} mutableCopy];
        if (o.endgameHint.from>=0) response[@"endgameHint"]=hint;
        if (blindTest) response[@"blindTest"]=@YES;
        if (o.fixedDepth) {
            response[@"hintDepth"]=hintDepth;
            response[@"proven"]=@(result.proven);
        }
        return response;
    } catch(const std::exception& e) {return @{@"error":@(e.what())};}
}
@end
