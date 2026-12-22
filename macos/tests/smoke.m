#define PET_SMOKE_TEST 1
#import "../mac-host.m"
static void check(BOOL ok, NSString *text) {
    NSLog(@"%@ %@", ok ? @"PASS" : @"FAIL", text);
    if (!ok)
        exit(1);
}
static void later(double seconds, void (^action)(void)) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), action);
}
@interface HideTest : Host
@property NSRect original;
@end
@implementation HideTest
- (WKWebsiteDataStore *)websiteDataStore {
    return WKWebsiteDataStore.nonPersistentDataStore;
}
- (BOOL)onScreen {
    NSArray *list =
        CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    for (NSDictionary *row in list)
        if ([row[@"kCGWindowNumber"] integerValue] == self.window.windowNumber)
            return YES;
    return NO;
}
- (void)menu:(NSString *)name {
    NSInteger index = [self.item.menu indexOfItemWithTitle:name];
    check(index >= 0 && self.item.visible, name);
    [self.item.menu performActionForItemAtIndex:index];
}
- (void)runJS:(NSString *)code next:(void (^)(void))next {
    [self.view evaluateJavaScript:code
                completionHandler:^(id result, NSError *err) {
                    if (err)
                        NSLog(@"%@", err);
                    check(!err && [result boolValue], code);
                    next();
                }];
}
- (void)applicationDidFinishLaunching:(NSNotification *)n {
    [super applicationDidFinishLaunching:n];
    self.follow.state = NSControlStateValueOff;
    [self refreshVisibility];
    later(25, ^{
        NSLog(@"timeout");
        exit(2);
    });
    later(1.8, ^{
        check([self onScreen] && self.window.visible, @"initially shown");
        self.original = self.window.frame;
        [self
            runJS:@"window.draws=0;window.plays=0;window.stops=0;const "
                  @"proto=CanvasRenderingContext2D.prototype,clear=proto.clearRect;proto.clearRect="
                  @"function(...args){draws++;return "
                  @"clear.apply(this,args)};HTMLMediaElement.prototype.play=async()=>{plays++};"
                  @"HTMLMediaElement.prototype.pause=()=>{stops++};window.petVisible && !!window.petHit"
             next:^{
                 [self menu:@"隐藏桌宠"];
                 [self refreshVisibility];
                 later(.6, ^{
                     [self checkHidden];
                 });
             }];
    });
}
- (void)checkHidden {
    check(!self.window.visible && ![self onScreen] && self.hitTimer.fireDate.timeIntervalSinceNow > 3600,
          @"window removed and hit timer suspended after refresh");
    [self runJS:@"window.before=draws;petEvent('start');petEvent('completion');window.petHidden && "
                @"!window.petVisible && stops>=2 && !plays && document.querySelector('#bubble').hidden"
           next:^{
               later(.6, ^{
                   [self runJS:@"draws===before"
                          next:^{
                              [self menu:@"显示桌宠"];
                              later(.8, ^{
                                  [self checkRestored];
                              });
                          }];
               });
           }];
}
- (void)checkRestored {
    check(self.window.visible && [self onScreen] && NSEqualRects(self.window.frame, self.original),
          @"visible in same position");
    [self runJS:@"window.petVisible && !window.petHidden && draws>before && !plays"
           next:^{
               [self runJS:@"document.querySelector('canvas').dispatchEvent(new "
                           @"MouseEvent('contextmenu',{bubbles:true,cancelable:true}));const "
                           @"button=document.getElementById('hide');const "
                           @"shown=!!button.offsetWidth;button.click();shown && "
                           @"document.querySelector('.tools').hidden"
                      next:^{
                          later(.6, ^{
                              check(!self.window.visible && ![self onScreen] && !self.window.panelOpen,
                                    @"right-click panel hide");
                              self.follow.state = NSControlStateValueOn;
                              [self refreshVisibility];
                              self.follow.state = NSControlStateValueOff;
                              [self refreshVisibility];
                              check(!self.window.visible,
                                    @"front app policy does not override manual hide");
                              [self menu:@"唤回到鼠标所在屏幕"];
                              later(.6, ^{
                                  check(self.window.visible && [self onScreen] &&
                                            [self.visibilityItem.title isEqual:@"隐藏桌宠"],
                                        @"recall clears manual hide");
                                  exit(0);
                              });
                          });
                      }];
           }];
}
@end
int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        HideTest *test = [HideTest new];
        app.delegate = test;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app run];
        (void)test.window;
    }
}
