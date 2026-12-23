#import "JQEngineBridge.h"
#include "JQ2Core.hpp"
#include "../cpp/Jieqi.hpp"
#include <atomic>
#include <exception>

@implementation JQEngineBridge {
    std::atomic<NSInteger> _generation;
}
- (instancetype)init {
    if ((self = [super init])) _generation.store(0);
    return self;
}
- (NSInteger)beginRequest { return ++_generation; }
- (void)cancelRequest:(NSInteger)request {
    const auto next = request + 1;
    _generation.compare_exchange_strong(request, next);
}
- (void)cancelAll { ++_generation; }
- (NSString *)search:(NSString *)input request:(NSInteger)request {
    try {
        const auto* generation = &_generation;
        const auto response = jieqi::analyze(input.UTF8String, true, [generation, request] {
            return generation->load() != request;
        });
        return [NSString stringWithUTF8String:response.c_str()];
    } catch (const std::exception&) {
        return @"null";
    }
}
- (NSString *)searchV2:(NSString *)input profile:(NSString *)profile timeMs:(NSInteger)timeMs request:(NSInteger)request {
    if (timeMs < 1 || timeMs > 1000) return @"null";
    try {
        const auto* generation = &_generation;
        const auto response = jieqi::analyzeV2(input.UTF8String, profile.UTF8String, static_cast<int>(timeMs),
            [generation, request] { return generation->load() != request; });
        return [NSString stringWithUTF8String:response.c_str()];
    } catch (const std::exception&) {
        return @"null";
    }
}
@end
