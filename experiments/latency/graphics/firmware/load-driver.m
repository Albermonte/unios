// SPDX-License-Identifier: GPL-3.0-or-later
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <stdio.h>

int main(void) {
    @autoreleasepool {
        NSBundle *bundle = [NSBundle bundleWithPath:@"/System/Library/Extensions/reims-graphics.bundle"];
        NSError *error = nil;
        if (!bundle || ![bundle loadAndReturnError:&error]) {
            fprintf(stderr, "Driver load failed: %s\n", error.localizedDescription.UTF8String ?: "bundle missing");
            return 1;
        }
        Class principal = bundle.principalClass;
        if (!principal || [NSBundle bundleForClass:principal] != bundle) {
            fprintf(stderr, "Driver principal class missing or owned by another bundle\n");
            return 2;
        }
        printf("Loaded %s (%s)\n", bundle.bundleIdentifier.UTF8String, NSStringFromClass(principal).UTF8String);
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        printf("Default Metal device: %s\n", device ? device.name.UTF8String : "none");
        return 0;
    }
}
