// SPDX-License-Identifier: GPL-3.0-or-later
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurfaceRef.h>
#import <Metal/Metal.h>
#include <stdio.h>

#ifndef UNIOS_EXPECTED_B
#define UNIOS_EXPECTED_B 223
#define UNIOS_EXPECTED_G 128
#define UNIOS_EXPECTED_R 32
#define UNIOS_EXPECTED_A 255
#endif

int main(void) {
    @autoreleasepool {
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (!device) { fprintf(stderr, "No Metal device\n"); return 1; }
        NSError *error = nil;
        NSURL *url = [NSURL fileURLWithPath:@"/usr/local/bin/unios.metallib"];
        id<MTLLibrary> library = [device newLibraryWithURL:url error:&error];
        if (!library) { fprintf(stderr, "Library: %s\n", error.localizedDescription.UTF8String); return 2; }

        MTLRenderPipelineDescriptor *pipeline = [MTLRenderPipelineDescriptor new];
        pipeline.vertexFunction = [library newFunctionWithName:@"unios_vertex"];
        pipeline.fragmentFunction = [library newFunctionWithName:@"unios_fragment"];
        pipeline.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
        id<MTLRenderPipelineState> state = [device newRenderPipelineStateWithDescriptor:pipeline error:&error];
        if (!state) { fprintf(stderr, "Pipeline: %s\n", error.localizedDescription.UTF8String); return 3; }
        enum { side = 64 };
        MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
            width:side height:side mipmapped:NO];
        desc.usage = MTLTextureUsageRenderTarget;
        desc.storageMode = MTLStorageModeShared;
        NSDictionary *surfaceProperties = @{
            (id)kIOSurfaceWidth: @(side), (id)kIOSurfaceHeight: @(side),
            (id)kIOSurfaceBytesPerElement: @4, (id)kIOSurfaceBytesPerRow: @(side * 4),
            (id)kIOSurfaceAllocSize: @(side * side * 4), (id)kIOSurfacePixelFormat: @(0x42475241),
        };
        IOSurfaceRef surface = IOSurfaceCreate((__bridge CFDictionaryRef)surfaceProperties);
        id<MTLTexture> texture = surface ? [device newTextureWithDescriptor:desc iosurface:surface plane:0] : nil;
        id<MTLCommandQueue> queue = [device newCommandQueue];
        id<MTLCommandBuffer> commands = [queue commandBuffer];
        if (!texture) { fprintf(stderr, "Texture unavailable\n"); return 4; }
        if (!queue) { fprintf(stderr, "Command queue unavailable\n"); return 4; }
        if (!commands) { fprintf(stderr, "Command buffer unavailable\n"); return 4; }
        MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = texture;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 1);
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        id<MTLRenderCommandEncoder> encoder = [commands renderCommandEncoderWithDescriptor:pass];
        if (!encoder) { fprintf(stderr, "No render encoder\n"); return 5; }
        [encoder setRenderPipelineState:state];
#ifdef UNIOS_UNSUPPORTED_CONTROL
        [encoder setCullMode:MTLCullModeBack];
#endif
        [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [encoder endEncoding];
        [commands commit];
        [commands waitUntilCompleted];
#ifdef UNIOS_UNSUPPORTED_CONTROL
        if (commands.status != MTLCommandBufferStatusError) {
            fprintf(stderr, "Unsupported command was not rejected: %ld\n", (long)commands.status);
            return 8;
        }
        printf("Unsupported render command rejected by host\n");
        return 0;
#endif
        if (commands.status != MTLCommandBufferStatusCompleted) {
            fprintf(stderr, "Command completion: %ld\n", (long)commands.status);
            return 6;
        }
        uint8_t bytes[side * side * 4] = {0};
        [texture getBytes:bytes bytesPerRow:side * 4 fromRegion:MTLRegionMake2D(0, 0, side, side) mipmapLevel:0];
        unsigned matched = 0;
        for (size_t i = 0; i < sizeof(bytes); i += 4)
            matched += bytes[i] == UNIOS_EXPECTED_B && bytes[i + 1] == UNIOS_EXPECTED_G &&
                bytes[i + 2] == UNIOS_EXPECTED_R && bytes[i + 3] == UNIOS_EXPECTED_A;
        printf("Metal device %s; verified %u/%d BGRA pixels\n", device.name.UTF8String, matched, side * side);
        if (surface) CFRelease(surface);
        return matched == side * side ? 0 : 7;
    }
}
