// Asks SpringBoard to start com.apple.Preferences without bringing it to the foreground,
// through the two public-to-the-OS launch interfaces, and reports what happened.
// It has no entitlements: it measures what an ordinary guest process is allowed.
#import <Foundation/Foundation.h>
#import <dlfcn.h>
#import <mach/mach_time.h>
#import <objc/message.h>
#import <stdio.h>

static NSString* const kBundle = @"com.apple.Preferences";
static const char* const kHomeReady = "/private/var/idroid/home-ready";
static const char* const kLog = "/private/var/tmp/unios-prewarm.ndjson";

static double now_ms(void) {
  static mach_timebase_info_data_t base;
  if (!base.denom) mach_timebase_info(&base);
  return (double)mach_continuous_time() * base.numer / base.denom / 1e6;
}

static void emit(NSDictionary* record) {
  NSMutableDictionary* line = [record mutableCopy];
  line[@"ms"] = @(now_ms());
  NSData* json = [NSJSONSerialization dataWithJSONObject:line options:NSJSONWritingSortedKeys error:nil];
  FILE* f = fopen(kLog, "a");
  FILE* outs[] = {stdout, f};
  for (int i = 0; i < 2; i++) {
    if (!outs[i]) continue;
    fwrite(json.bytes, 1, json.length, outs[i]);
    fputc('\n', outs[i]);
    fflush(outs[i]);
  }
  if (f) fclose(f);
}

// ikernel's proc_info lists only the caller, so ask RunningBoard, which tracks every app.
static NSDictionary* process_state(NSString* bundle) {
  static Class predicateClass, handleClass;
  if (!handleClass) {
    dlopen("/System/Library/PrivateFrameworks/RunningBoardServices.framework/RunningBoardServices", RTLD_NOW);
    predicateClass = NSClassFromString(@"RBSProcessPredicate");
    handleClass = NSClassFromString(@"RBSProcessHandle");
  }
  if (!predicateClass || !handleClass) return @{@"error" : @"RunningBoardServices classes missing"};
  id predicate = ((id(*)(Class, SEL, NSString*))objc_msgSend)(predicateClass, NSSelectorFromString(@"predicateMatchingBundleIdentifier:"), bundle);
  NSError* error = nil;
  id handle = ((id(*)(Class, SEL, id, NSError**))objc_msgSend)(handleClass, NSSelectorFromString(@"handleForPredicate:error:"), predicate, &error);
  if (!handle) return @{@"pid" : @0, @"error" : error.localizedDescription ?: @"", @"code" : @(error.code)};
  pid_t pid = ((pid_t(*)(id, SEL))objc_msgSend)(handle, NSSelectorFromString(@"rbs_pid"));
  id state = ((id(*)(id, SEL))objc_msgSend)(handle, NSSelectorFromString(@"currentState"));
  unsigned char task = state ? ((unsigned char (*)(id, SEL))objc_msgSend)(state, NSSelectorFromString(@"taskState")) : 0;
  return @{@"pid" : @(pid), @"taskState" : @(task)};
}

static NSDictionary* preferences_state(void) { return process_state(kBundle); }
static pid_t preferences_pid(void) { return [preferences_state()[@"pid"] intValue]; }
static pid_t springboard_pid(void) { return [process_state(@"com.apple.springboard")[@"pid"] intValue]; }

static void watch(NSString* method, double start, double seconds) {
  NSDictionary* last = nil;
  while (now_ms() - start < seconds * 1000) {
    NSDictionary* state = preferences_state();
    if (![state isEqual:last]) {
      emit(@{@"event" : @"state", @"method" : method, @"state" : state, @"afterMs" : @(now_ms() - start)});
      last = state;
    }
    usleep(50000);
  }
  emit(@{@"event" : @"watch-end", @"method" : method, @"seconds" : @(seconds)});
}

static void springboard_services(void) {
  void* sbs = dlopen("/System/Library/PrivateFrameworks/SpringBoardServices.framework/SpringBoardServices", RTLD_NOW);
  int (*launch)(CFStringRef, CFDictionaryRef, Boolean) = sbs ? dlsym(sbs, "SBSLaunchApplicationWithIdentifierAndLaunchOptions") : NULL;
  CFStringRef (*describe)(int) = sbs ? dlsym(sbs, "SBSApplicationLaunchingErrorString") : NULL;
  CFStringRef* suspendedKey = sbs ? dlsym(sbs, "SBSApplicationLaunchOptionLaunchSuspendedKey") : NULL;
  if (!launch || !suspendedKey) {
    emit(@{@"event" : @"unavailable", @"method" : @"SBS", @"error" : @(dlerror() ?: "missing symbol")});
    return;
  }
  NSDictionary* options = @{(__bridge NSString*)*suspendedKey : @YES};
  double start = now_ms();
  int status = launch((__bridge CFStringRef)kBundle, (__bridge CFDictionaryRef)options, true);
  NSString* text = status && describe ? (__bridge NSString*)describe(status) : @"";
  emit(@{@"event" : @"result", @"method" : @"SBS", @"status" : @(status), @"error" : text ?: @"", @"callMs" : @(now_ms() - start)});
  watch(@"SBS", start, 30);
}

static void frontboard_services(void) {
  dlopen("/System/Library/PrivateFrameworks/FrontBoardServices.framework/FrontBoardServices", RTLD_NOW);
  Class service = NSClassFromString(@"FBSOpenApplicationService"), optionsClass = NSClassFromString(@"FBSOpenApplicationOptions");
  NSString* __unsafe_unretained* suspendedKey = (NSString* __unsafe_unretained*)dlsym(RTLD_DEFAULT, "FBSOpenApplicationOptionKeyActivateSuspended");
  if (!service || !optionsClass || !suspendedKey) {
    emit(@{@"event" : @"unavailable", @"method" : @"FBS"});
    return;
  }
  id endpoint = ((id(*)(Class, SEL))objc_msgSend)(service, NSSelectorFromString(@"serviceWithDefaultShellEndpoint"));
  id options = ((id(*)(Class, SEL, NSDictionary*))objc_msgSend)(optionsClass, NSSelectorFromString(@"optionsWithDictionary:"), @{*suspendedKey : @YES});
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  double start = now_ms();
  __block double replied = 0;
  void (^completion)(id, NSError*) = ^(id process, NSError* error) {
    replied = now_ms();
    pid_t pid = process && [process respondsToSelector:@selector(pid)] ? ((pid_t(*)(id, SEL))objc_msgSend)(process, @selector(pid)) : 0;
    emit(@{@"event" : @"result", @"method" : @"FBS", @"pid" : @(pid), @"domain" : error.domain ?: @"", @"code" : @(error.code),
           @"error" : error.localizedDescription ?: @"", @"reason" : error.localizedFailureReason ?: @"", @"callMs" : @(replied - start)});
    dispatch_semaphore_signal(done);
  };
  ((void (*)(id, SEL, NSString*, id, id))objc_msgSend)(endpoint, NSSelectorFromString(@"openApplication:withOptions:completion:"), kBundle, options, completion);
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC))) emit(@{@"event" : @"timeout", @"method" : @"FBS"});
  watch(@"FBS", start, 30);
}

int main(int argc, char** argv) {
  @autoreleasepool {
    emit(@{@"event" : @"start", @"uid" : @(getuid()), @"pid" : @(getpid())});
    double waited = now_ms();
    while (access(kHomeReady, F_OK) && !springboard_pid() && now_ms() - waited < 20 * 60 * 1000) sleep(1);
    emit(@{@"event" : @"home-ready", @"waitedMs" : @(now_ms() - waited), @"marker" : @(!access(kHomeReady, F_OK)),
           @"springboard" : process_state(@"com.apple.springboard")});
    sleep(argc > 1 ? atoi(argv[1]) : 30);
    emit(@{@"event" : @"before", @"state" : preferences_state()});
    springboard_services();
    if (!preferences_pid()) frontboard_services();
    emit(@{@"event" : @"end"});
  }
  return 0;
}
