#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
@interface JQEngineBridge : NSObject
- (NSInteger)beginRequest;
- (void)cancelRequest:(NSInteger)request;
- (void)cancelAll;
- (NSString *)search:(NSString *)input request:(NSInteger)request NS_SWIFT_NAME(search(_:request:));
- (NSString *)searchV2:(NSString *)input profile:(NSString *)profile timeMs:(NSInteger)timeMs request:(NSInteger)request
    NS_SWIFT_NAME(searchV2(_:profile:timeMs:request:));
@end
NS_ASSUME_NONNULL_END
