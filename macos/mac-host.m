#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <ServiceManagement/ServiceManagement.h>
#import <notify.h>

static NSString *const ChatGPTBundle = @"com.openai.codex";
static NSString *const Entry = @"pet://localhost/index.html";

@interface PetWindow : NSWindow
@property NSPoint startMouse;
@property NSPoint startOrigin;
@property BOOL movingPet;
@property BOOL mayDrag;
@property BOOL panelOpen;
@end
@implementation PetWindow
- (void)sendEvent:(NSEvent *)event {
    if (event.type == NSEventTypeLeftMouseDown) {
        self.startMouse = [self convertPointToScreen:event.locationInWindow];
        self.startOrigin = self.frame.origin;
        self.mayDrag = !self.panelOpen;
        self.movingPet = NO;
    } else if (self.mayDrag && event.type == NSEventTypeLeftMouseDragged) {
        NSPoint mouse = [self convertPointToScreen:event.locationInWindow];
        CGFloat dx = mouse.x - self.startMouse.x, dy = mouse.y - self.startMouse.y;
        if (dx * dx + dy * dy > 9)
            self.movingPet = YES;
        [super sendEvent:event];
        if (self.movingPet)
            [self setFrameOrigin:NSMakePoint(self.startOrigin.x + dx, self.startOrigin.y + dy)];
        return;
    }
    [super sendEvent:event];
}
- (BOOL)canBecomeKeyWindow {
    return YES;
}
@end

@interface Host
    : NSObject <NSApplicationDelegate, WKURLSchemeHandler, WKNavigationDelegate, WKScriptMessageHandler>
@property(strong) PetWindow *window;
@property(strong) WKWebView *view;
@property(strong) NSStatusItem *item;
@property(strong) NSMenuItem *follow;
@property(strong) NSMenuItem *visibilityItem;
@property(nonatomic, getter=isPetHidden) BOOL petHidden;
@property(strong) NSTimer *windowTimer;
@property(copy) NSSet<NSNumber *> *chatWindows;
@property NSTimeInterval ignoreFocusReturnUntil;
@property BOOL confirmingMinimize;
@property CGFloat panelPadding;
@property BOOL initialSizeApplied;
@property(strong) NSMenuItem *login;
@property BOOL hitPending;
@property BOOL querying;
@property BOOL lastLeft;
@property BOOL displayAsleep;
@property BOOL sessionInactive;

@property(strong) NSTimer *hitTimer;
@end
@implementation Host
- (void)script:(NSString *)code {
    [self.view evaluateJavaScript:code completionHandler:nil];
}
- (void)metrics:(NSString *)text {
    [self.view callAsyncJavaScript:@"window.petMetrics(message)"
                         arguments:@{@"message" : text}
                           inFrame:nil
                    inContentWorld:WKContentWorld.pageWorld
                 completionHandler:nil];
}
- (NSURL *)codexURL {
    return [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:ChatGPTBundle];
}
- (void)launchCodex {
    NSURL *url = self.codexURL;
    if (url)
        [NSWorkspace.sharedWorkspace openApplicationAtURL:url
                                            configuration:NSWorkspaceOpenConfiguration.configuration
                                        completionHandler:nil];
    else
        [self metrics:@"未找到安装的 Codex"];
}
- (void)usage {
    if (self.querying)
        return;
    self.querying = YES;
    NSString *cli =
        [[self.codexURL URLByAppendingPathComponent:@"Contents/Resources/codex-cli/bin/codex"] path];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        NSTask *task = [NSTask new];
        task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/python3"];
        task.arguments = @[ [NSBundle.mainBundle pathForResource:@"usage" ofType:@"py"], cli ?: @"" ];
        task.currentDirectoryURL = NSBundle.mainBundle.resourceURL;
        NSPipe *pipe = [NSPipe pipe];
        task.standardOutput = pipe;
        task.standardError = NSFileHandle.fileHandleWithNullDevice;
        NSString *value = @"官方接口暂不可用";
        if ([task launchAndReturnError:nil]) {
            NSData *data = pipe.fileHandleForReading.readDataToEndOfFile;
            if (data.length)
                value = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: value;
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            self.querying = NO;
            [self metrics:value];
        });
    });
}
// Only use window IDs and geometry. No title, content, or accessibility access.
- (NSSet<NSNumber *> *)chatWindowIDs:(pid_t)pid {
    NSArray *rows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    NSMutableSet *ids = [NSMutableSet set];
    for (NSDictionary *row in rows) {
        if ([row[@"kCGWindowOwnerPID"] intValue] != pid || [row[@"kCGWindowLayer"] intValue] != 0)
            continue;
        NSDictionary *bounds = row[@"kCGWindowBounds"];
        if ([bounds[@"Width"] doubleValue] >= 240 && [bounds[@"Height"] doubleValue] >= 160)
            [ids addObject:row[@"kCGWindowNumber"]];
    }
    return ids;
}
- (void)stopWindowWatch {
    [self.windowTimer invalidate];
    self.windowTimer = nil;
    self.chatWindows = nil;
    self.confirmingMinimize = NO;
}
- (void)watchChatGPT:(BOOL)baseline {
    NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
    BOOL chatActive = [front.bundleIdentifier isEqual:ChatGPTBundle];
    if (self.displayAsleep || self.sessionInactive || (self.petHidden && !chatActive)) {
        [self stopWindowWatch];
        return;
    }
    NSRunningApplication *app =
        chatActive
            ? front
            : [NSRunningApplication runningApplicationsWithBundleIdentifier:ChatGPTBundle].firstObject;
    if (!app || app.terminated) {
        [self stopWindowWatch];
        return;
    }
    NSSet *visible = [self chatWindowIDs:app.processIdentifier];
    if (!baseline && self.petHidden && chatActive && visible.count &&
        ![visible isSubsetOfSet:self.chatWindows ?: [NSSet set]]) {
        [self setPetHidden:NO];
        return;
    }
    // Confirm the last window is gone across two ticks, not just a focus change.
    if (!baseline && !self.petHidden && self.chatWindows.count && !visible.count && !app.hidden) {
        if (self.confirmingMinimize)
            [self setPetHidden:YES];
        else
            self.confirmingMinimize = YES;
        return;
    }
    self.confirmingMinimize = NO;
    self.chatWindows = visible;
    if (!self.windowTimer) {
        self.windowTimer = [NSTimer scheduledTimerWithTimeInterval:0.8
                                                           repeats:YES
                                                             block:^(NSTimer *timer) {
                                                                 [self watchChatGPT:NO];
                                                             }];
        self.windowTimer.tolerance = 0.15;
    }
}
- (void)chatApplicationChanged:(NSNotification *)note {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if (![app.bundleIdentifier isEqual:ChatGPTBundle]) {
        if (self.petHidden && [note.name isEqual:NSWorkspaceDidActivateApplicationNotification])
            [self stopWindowWatch];
        return;
    }
    if ([note.name isEqual:NSWorkspaceDidTerminateApplicationNotification]) {
        [self setPetHidden:YES];
        [self stopWindowWatch];
        return;
    }
    if (!self.petHidden) {
        if (!self.windowTimer)
            [self watchChatGPT:YES];
        return;
    }
    // Hiding the key pet window can hand focus straight back to ChatGPT.
    BOOL returned = [note.name isEqual:NSWorkspaceDidActivateApplicationNotification] &&
                    NSProcessInfo.processInfo.systemUptime < self.ignoreFocusReturnUntil;
    self.ignoreFocusReturnUntil = 0;
    [self stopWindowWatch];
    [self watchChatGPT:returned];
}
- (void)setPetHidden:(BOOL)hidden {
    if (self.petHidden == hidden)
        return;
    _petHidden = hidden;
    self.ignoreFocusReturnUntil =
        hidden && NSApp.active ? NSProcessInfo.processInfo.systemUptime + 0.6 : 0;
    [self stopWindowWatch];
    [self watchChatGPT:YES];
    self.visibilityItem.title = hidden ? @"显示桌宠" : @"隐藏桌宠";
    [self refreshVisibility];
    [self updateRendering];
    if (!hidden)
        [self script:@"window.dispatchEvent(new Event('pet-wake'))"];
}
- (void)togglePet:(id)sender {
    [self setPetHidden:!self.petHidden];
}
// Keep the character centered in its window. Only the settings panel needs
// extra room when the transparent margins extend beyond a screen edge.
- (void)setPanelOpen:(BOOL)open {
    if (self.window.panelOpen == open)
        return;
    self.window.panelOpen = open;
    NSRect frame = self.window.frame;
    if (!open) {
        if (self.panelPadding > 0) {
            [self.window setFrame:NSInsetRect(frame, self.panelPadding, 0) display:YES];
            self.panelPadding = 0;
        }
        return;
    }
    NSRect safe = (self.window.screen ?: NSScreen.mainScreen).visibleFrame;
    CGFloat center = NSMidX(frame);
    CGFloat offset = fmax(NSMinX(safe) + 184, fmin(center, NSMaxX(safe) - 184)) - center;
    self.panelPadding = ceil(fmax(0, fabs(offset) + 184 - NSWidth(frame) / 2));
    if (self.panelPadding > 0)
        [self.window setFrame:NSInsetRect(frame, -self.panelPadding, 0) display:YES];
    [self
        script:[NSString
                   stringWithFormat:@"document.querySelector('.tools').style.left='calc(50%% + %.1fpx)'",
                                    offset]];
}
- (void)recall {
    if (self.window.panelOpen) {
        [self setPanelOpen:NO];
        [self script:@"document.getElementById('close').click()"];
    }
    [self setPetHidden:NO];
    NSPoint cursor = NSEvent.mouseLocation;
    for (NSScreen *screen in NSScreen.screens)
        if (NSPointInRect(cursor, screen.frame)) {
            NSRect r = screen.visibleFrame, w = self.window.frame;
            [self.window
                setFrameOrigin:NSMakePoint(NSMidX(r) - w.size.width / 2, NSMidY(r) - w.size.height / 2)];
            break;
        }
    [self.window makeKeyAndOrderFront:nil];
}
- (void)settings {
    [self recall];
    [NSApp activateIgnoringOtherApps:YES];
    [self script:@"window.petSettings?.()"];
}
- (void)refreshVisibility {
    if (self.petHidden) {
        if (self.window.visible)
            [self.window orderOut:nil];
        return;
    }
    NSString *front = NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier;
    if (self.follow.state && ![front isEqual:ChatGPTBundle] &&
        ![front isEqual:NSBundle.mainBundle.bundleIdentifier])
        [self.window orderOut:nil];
    else
        [self.window orderFront:nil];
}
- (void)toggleFollow {
    self.follow.state = !self.follow.state;
    [NSUserDefaults.standardUserDefaults setBool:self.follow.state forKey:@"onlyCodexFront"];
    [self refreshVisibility];
}
- (void)toggleLogin {
    if (@available(macOS 13.0, *)) {
        NSError *error = nil;
        SMAppService *service = SMAppService.mainAppService;
        if (service.status == SMAppServiceStatusEnabled ||
            service.status == SMAppServiceStatusRequiresApproval)
            [service unregisterAndReturnError:&error];
        else
            [service registerAndReturnError:&error];
        self.login.state = service.status == SMAppServiceStatusEnabled;
        if (error || service.status == SMAppServiceStatusRequiresApproval) {
            NSAlert *alert = [NSAlert new];
            alert.messageText = @"登录项";
            alert.informativeText = error.localizedDescription ?: @"请在系统设置的登录项中批准。";
            [alert runModal];
        }
    }
}
- (void)updateRendering {
    BOOL visible = !self.petHidden && self.window.visible &&
                   (self.window.occlusionState & NSWindowOcclusionStateVisible) && !self.displayAsleep &&
                   !self.sessionInactive;

    self.hitTimer.fireDate = visible ? NSDate.date : NSDate.distantFuture;
    if (!visible)
        self.window.ignoresMouseEvents = NO;
    NSString *flag = visible ? @"true" : @"false";
    [self script:[NSString stringWithFormat:@"window.petHidden=%@;window.petVisible=%@;window."
                                            @"dispatchEvent(new Event('pet-visibility'))",
                                            self.petHidden ? @"true" : @"false", flag]];
}
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    [self updateRendering];
}
- (void)desktop {
    self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    self.item.button.image = [NSImage imageWithSystemSymbolName:@"pawprint.fill"
                                       accessibilityDescription:@"可露希尔桌宠"];
    self.item.button.toolTip = @"可露希尔桌宠";
    NSMenu *m = [NSMenu new];
    self.item.menu = m;
    for (NSArray *entry in @[
             @[ @"隐藏桌宠", @"togglePet:" ], @[ @"唤回到鼠标所在屏幕", @"recall" ],
             @[ @"桌宠设置", @"settings" ], @[ @"打开 Codex", @"launchCodex" ],
             @[ @"仅 Codex 前台显示", @"toggleFollow" ], @[ @"登录时启动", @"toggleLogin" ],
             @[ @"退出", @"terminate:" ]
         ]) {
        NSMenuItem *i = [m addItemWithTitle:entry[0]
                                     action:NSSelectorFromString(entry[1])
                              keyEquivalent:@""];
        i.target = [entry[1] isEqual:@"terminate:"] ? NSApp : self;
        if ([entry[1] isEqual:@"togglePet:"])
            self.visibilityItem = i;
        if ([entry[1] isEqual:@"toggleFollow"])
            self.follow = i;
        if ([entry[1] isEqual:@"toggleLogin"])
            self.login = i;
    }
    self.follow.state = [NSUserDefaults.standardUserDefaults boolForKey:@"onlyCodexFront"];
    if (@available(macOS 13.0, *))
        self.login.state = SMAppService.mainAppService.status == SMAppServiceStatusEnabled;
    NSNotificationCenter *nc = NSWorkspace.sharedWorkspace.notificationCenter;
    for (NSString *name in @[
             NSWorkspaceDidActivateApplicationNotification, NSWorkspaceDidUnhideApplicationNotification,
             NSWorkspaceDidLaunchApplicationNotification, NSWorkspaceDidTerminateApplicationNotification
         ]) {
        [nc addObserverForName:name
                        object:nil
                         queue:NSOperationQueue.mainQueue
                    usingBlock:^(NSNotification *n) {
                        [self chatApplicationChanged:n];
                        if ([name isEqual:NSWorkspaceDidActivateApplicationNotification])
                            [self refreshVisibility];
                    }];
    }
    [nc addObserverForName:NSWorkspaceDidLaunchApplicationNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *n) {
                    NSRunningApplication *app = n.userInfo[NSWorkspaceApplicationKey];
                    if ([app.bundleIdentifier isEqual:ChatGPTBundle])
                        [self script:@"window.petEvent?.('startup')"];
                }];
    [nc addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *n) {
                    [self watchChatGPT:YES];
                }];
    [self watchChatGPT:YES];
    for (NSString *event in @[ @"start", @"completion", @"failure", @"interrupted" ]) {
        int token;
        NSString *name = [@"org.closurecodex.pet." stringByAppendingString:event];
        notify_register_dispatch(name.UTF8String, &token, dispatch_get_main_queue(), ^(int t) {
            [self script:[NSString stringWithFormat:@"window.petEvent?.('%@')", event]];
        });
    }
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidChangeOcclusionStateNotification
                                                    object:self.window
                                                     queue:NSOperationQueue.mainQueue
                                                usingBlock:^(NSNotification *n) {
                                                    [self updateRendering];
                                                }];
    for (NSString *name in @[
             NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
             NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceSessionDidBecomeActiveNotification
         ]) {
        [nc addObserverForName:name
                        object:nil
                         queue:NSOperationQueue.mainQueue
                    usingBlock:^(NSNotification *n) {
                        if ([name isEqual:NSWorkspaceScreensDidSleepNotification])
                            self.displayAsleep = YES;
                        if ([name isEqual:NSWorkspaceScreensDidWakeNotification])
                            self.displayAsleep = NO;
                        if ([name isEqual:NSWorkspaceSessionDidResignActiveNotification])
                            self.sessionInactive = YES;
                        if ([name isEqual:NSWorkspaceSessionDidBecomeActiveNotification])
                            self.sessionInactive = NO;
                        [self watchChatGPT:YES];
                        [self updateRendering];
                    }];
    }
    __block NSPoint lastMouse = NSMakePoint(-1, -1);
    __block NSTimeInterval lastCheck = 0;
    self.hitTimer = [NSTimer
        scheduledTimerWithTimeInterval:0.05
                               repeats:YES
                                 block:^(NSTimer *t) {
                                     if (!self.window.visible || self.hitPending ||
                                         NSEvent.pressedMouseButtons)
                                         return;
                                     NSPoint mouse = self.window.mouseLocationOutsideOfEventStream;
                                     NSSize size = self.view.bounds.size;
                                     BOOL left = NSMidX(self.window.frame) <
                                                 NSMidX(self.window.screen.visibleFrame);
                                     if (left != self.lastLeft) {
                                         self.lastLeft = left;
                                         [self script:[NSString
                                                          stringWithFormat:
                                                              @"window.petLeftSide=%@;window."
                                                              @"dispatchEvent(new Event('pet-wake'))",
                                                              left ? @"true" : @"false"]];
                                     }
                                     if (!NSPointInRect(mouse, self.view.bounds)) {
                                         lastMouse = NSMakePoint(-1, -1);
                                         if (self.window.ignoresMouseEvents)
                                             self.window.ignoresMouseEvents = NO;
                                         return;
                                     }
                                     NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
                                     BOOL moved = !NSEqualPoints(mouse, lastMouse);
                                     if (!moved && now - lastCheck < 0.25)
                                         return;
                                     lastMouse = mouse;
                                     lastCheck = now;
                                     self.hitPending = YES;
                                     NSString *js =
                                         [NSString stringWithFormat:@"window.petHit?.(%f,%f,%@) ?? true",
                                                                    mouse.x, size.height - mouse.y,
                                                                    moved ? @"true" : @"false"];
                                     [self.view evaluateJavaScript:js
                                                 completionHandler:^(id hit, NSError *error) {
                                                     self.hitPending = NO;
                                                     if (!error && !NSEvent.pressedMouseButtons)
                                                         self.window.ignoresMouseEvents =
                                                             ![hit boolValue];
                                                 }];
                                 }];
    [self refreshVisibility];
}
- (WKWebsiteDataStore *)websiteDataStore {
    return WKWebsiteDataStore.defaultDataStore;
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = [self websiteDataStore];
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    [config setURLSchemeHandler:self forURLScheme:@"pet"];
    [config.userContentController addScriptMessageHandler:self name:@"pet"];
    WKWebView *view = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 300, 260) configuration:config];
    [view setValue:@NO forKey:@"drawsBackground"];
    view.navigationDelegate = self;
    self.view = view;
    self.window = [[PetWindow alloc] initWithContentRect:view.frame
                                               styleMask:NSWindowStyleMaskBorderless
                                                 backing:NSBackingStoreBuffered
                                                   defer:NO];
    self.window.opaque = NO;
    self.window.backgroundColor = NSColor.clearColor;
    self.window.hasShadow = NO;
    self.window.collectionBehavior =
        NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    self.window.level = NSFloatingWindowLevel;
    self.window.title = @"Closure Pet";
    self.window.contentView = view;
    // Keep the panel and bubble inside the visible work area on first launch.
    NSRect desktop = NSScreen.screens.firstObject.visibleFrame;
    NSSize initial = NSMakeSize(368, 398);
    NSPoint anchor = NSMakePoint(NSMaxX(desktop) - initial.width / 2 - 16, NSMinY(desktop) + 16);
    [self.window
        setFrame:NSMakeRect(anchor.x - initial.width / 2, anchor.y, initial.width, initial.height)
         display:NO];
    [self.window makeKeyAndOrderFront:nil];
    [self desktop];
    [view loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:Entry]]];
}
- (void)webView:(WKWebView *)view
    decidePolicyForNavigationAction:(WKNavigationAction *)action
                    decisionHandler:(void (^)(WKNavigationActionPolicy))reply {
    reply(action.targetFrame.isMainFrame && [action.request.URL.absoluteString isEqual:Entry]
              ? WKNavigationActionPolicyAllow
              : WKNavigationActionPolicyCancel);
}
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)msg {
    if (!msg.frameInfo.isMainFrame || ![msg.frameInfo.request.URL.absoluteString isEqual:Entry])
        return;
    if ([msg.body isEqual:@"launch"])
        [self launchCodex];
    if ([msg.body isEqual:@"usage"])
        [self usage];
    if ([msg.body isEqual:@"theme"]) {
        NSURL *url =
            [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"dist/closure-dark.txt"];
        [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[ url ]];
    }
    if ([msg.body isKindOfClass:NSDictionary.class]) {
        id scale = msg.body[@"size"], panel = msg.body[@"panel"];
        if ([panel isKindOfClass:NSNumber.class])
            [self setPanelOpen:[panel boolValue]];
        if ([scale isKindOfClass:NSNumber.class]) {
            double v = fmin(2, fmax(.6, [scale doubleValue]));
            double cloud = fmin(1.6, fmax(.6, [msg.body[@"cloudScale"] doubleValue]));
            NSRect old = self.window.frame;
            NSRect screen = self.window.screen.visibleFrame;
            NSSize size =
                NSMakeSize(fmax(368, fmax(300, 400 * cloud) * v), fmax(398, (260 + 160 * cloud) * v));
            BOOL firstLayout = !self.initialSizeApplied;
            self.initialSizeApplied = YES;
            if (NSEqualSizes(old.size, size))
                return;
            NSPoint origin = NSMakePoint(NSMidX(old) - size.width / 2, NSMinY(old));
            if (firstLayout) {
                origin.x = fmax(NSMinX(screen), NSMaxX(screen) - size.width - 16);
            } else {
                origin.x = fmax(NSMinX(screen), fmin(origin.x, NSMaxX(screen) - size.width));
            }
            origin.y = fmax(NSMinY(screen), fmin(origin.y, NSMaxY(screen) - size.height));
            [self.window setFrame:NSMakeRect(origin.x, origin.y, size.width, size.height) display:YES];
        }
    }
    if ([msg.body isEqual:@"hide"])
        [self setPetHidden:YES];
    if ([msg.body isEqual:@"quit"])
        [NSApp terminate:nil];
}
- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    NSString *base = [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@"dist"];
    base = base.stringByResolvingSymlinksInPath;
    NSString *file = [base stringByAppendingPathComponent:url.path].stringByResolvingSymlinksInPath;
    NSDictionary *types = @{
        @"html" : @"text/html",
        @"js" : @"text/javascript",
        @"css" : @"text/css",
        @"json" : @"application/json",
        @"png" : @"image/png",
        @"atlas" : @"text/plain",
        @"wav" : @"audio/wav",
        @"ogg" : @"audio/ogg",
        @"m4a" : @"audio/mp4",
        @"woff2" : @"font/woff2"
    };
    NSString *mime = types[file.pathExtension];
    NSData *data = nil;
    if ([url.scheme isEqual:@"pet"] && [url.host isEqual:@"localhost"] &&
        [file hasPrefix:[base stringByAppendingString:@"/"]] && mime)
        data = [NSData dataWithContentsOfFile:file];
    if (!data) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain
                                                   code:NSURLErrorFileDoesNotExist
                                               userInfo:nil]];
        return;
    }
    NSDictionary *headers = @{
        @"Content-Type" : mime,
        @"Content-Length" : [@(data.length) stringValue],
        @"Content-Security-Policy" :
            @"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src "
            @"'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
    };
    [task didReceiveResponse:[[NSHTTPURLResponse alloc] initWithURL:url
                                                         statusCode:200
                                                        HTTPVersion:@"HTTP/1.1"
                                                       headerFields:headers]];
    [task didReceiveData:data];
    [task didFinish];
}
- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task {
}
@end

#ifndef PET_SMOKE_TEST
int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        Host *host = [Host new];
        app.delegate = host;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app run];
        (void)host.window;
    }
    return 0;
}
#endif
