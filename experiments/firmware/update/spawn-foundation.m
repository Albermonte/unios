#import <Foundation/Foundation.h>
#include <stdio.h>
#include <unistd.h>

int spawn_test(int argc, char **argv);

int main(int argc, char **argv) {
  @autoreleasepool {
    NSString *marker = [@[@"foundation", @"ready"] componentsJoinedByString:@" "];
    if (![marker isEqualToString:@"foundation ready"]) return 70;
    printf("%s pid %d\n", marker.UTF8String, getpid());
    fflush(stdout);
  }
  // Hold both address spaces long enough for an external smaps sample.
  if (argc > 1) sleep(2);
  return spawn_test(argc, argv);
}
