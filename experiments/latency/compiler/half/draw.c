// SPDX-License-Identifier: GPL-2.0-or-later
#include <CoreGraphics/CoreGraphics.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

enum { width = 256, height = 320, rounds = 24 };

int main(void) {
    uint8_t *pixels = calloc(height, width * 4);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!pixels || !space) return 1;
    CGContextRef ctx = CGBitmapContextCreate(pixels, width, height, 8, width * 4, space,
                                              kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    const CGFloat colors[] = {0.25, 0.02, 0.70, 0.85, 0.90, 0.20, 0.06, 0.70};
    CGGradientRef gradient = CGGradientCreateWithColorComponents(space, colors, NULL, 2);
    if (!ctx || !gradient) return 2;
    struct timespec begin, finish;
    clock_gettime(CLOCK_MONOTONIC, &begin);
    for (unsigned frame = 0; frame < rounds; frame++) {
        CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
        CGContextFillRect(ctx, CGRectMake(0, 0, width, height));
        for (unsigned layer = 0; layer < 9; layer++) {
            CGFloat x = 7 + (13 * layer + frame) % 70;
            CGFloat y = 9 + (29 * layer + frame) % 110;
            CGContextSaveGState(ctx);
            CGContextAddEllipseInRect(ctx, CGRectMake(x, y, 150, 100));
            CGContextClip(ctx);
            CGContextDrawLinearGradient(ctx, gradient, CGPointMake(x, y), CGPointMake(x + 150, y + 100), 0);
            CGContextRestoreGState(ctx);
        }
        CGContextFlush(ctx);
    }
    clock_gettime(CLOCK_MONOTONIC, &finish);
    uint32_t hash = UINT32_C(2166136261);
    unsigned colored = 0;
    for (size_t i = 0; i < width * height; i++) {
        const uint8_t *p = pixels + 4 * i;
        if (p[3] != 255) return 3;
        colored += p[0] != 255 || p[1] != 255 || p[2] != 255;
        for (unsigned c = 0; c < 4; c++) hash = (hash ^ p[c]) * UINT32_C(16777619);
    }
    int64_t ns = ((int64_t)finish.tv_sec - begin.tv_sec) * INT64_C(1000000000) +
                 finish.tv_nsec - begin.tv_nsec;
    printf("rounds=%u colored=%u rgba=%08" PRIx32 " render_ns=%" PRId64 "\n", rounds, colored, hash, ns);
    CGGradientRelease(gradient);
    CGContextRelease(ctx);
    CGColorSpaceRelease(space);
    free(pixels);
    return colored > width * height / 10 && colored < width * height * 3 / 4 && ns > 0 ? 0 : 4;
}
