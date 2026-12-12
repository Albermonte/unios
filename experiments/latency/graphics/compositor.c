// SPDX-License-Identifier: GPL-3.0-or-later
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "compositor_frag.h"
#include "compositor_vert.h"

#define W 64
#define H 64
#define LAYER_X 16
#define LAYER_Y 20
#define LAYER_W 32
#define LAYER_H 24
#define MEASURED_FRAMES 32

extern PFN_vkVoidFunction vk_icdGetInstanceProcAddr(VkInstance instance, const char *name);

#define GLOBAL_FUNCTIONS(X) X(vkCreateInstance)
#define INSTANCE_FUNCTIONS(X) \
    X(vkDestroyInstance) X(vkEnumeratePhysicalDevices) X(vkGetPhysicalDeviceProperties) \
    X(vkGetPhysicalDeviceMemoryProperties) X(vkCreateDevice) X(vkGetDeviceProcAddr)
#define DEVICE_FUNCTIONS(X) \
    X(vkDestroyDevice) X(vkGetDeviceQueue) X(vkCreateBuffer) X(vkGetBufferMemoryRequirements) \
    X(vkAllocateMemory) X(vkBindBufferMemory) X(vkMapMemory) X(vkUnmapMemory) X(vkDestroyBuffer) \
    X(vkFreeMemory) X(vkCreateImage) X(vkGetImageMemoryRequirements) X(vkBindImageMemory) \
    X(vkDestroyImage) X(vkCreateImageView) X(vkDestroyImageView) X(vkCreateSampler) \
    X(vkDestroySampler) X(vkCreateDescriptorSetLayout) X(vkDestroyDescriptorSetLayout) \
    X(vkCreateDescriptorPool) X(vkDestroyDescriptorPool) X(vkAllocateDescriptorSets) \
    X(vkUpdateDescriptorSets) X(vkCreateRenderPass) X(vkDestroyRenderPass) X(vkCreateFramebuffer) \
    X(vkDestroyFramebuffer) X(vkCreatePipelineLayout) X(vkDestroyPipelineLayout) \
    X(vkCreateShaderModule) X(vkDestroyShaderModule) X(vkCreateGraphicsPipelines) \
    X(vkDestroyPipeline) X(vkCreateCommandPool) X(vkDestroyCommandPool) X(vkAllocateCommandBuffers) \
    X(vkBeginCommandBuffer) X(vkEndCommandBuffer) X(vkCmdPipelineBarrier) X(vkCmdCopyBufferToImage) \
    X(vkCmdBeginRenderPass) X(vkCmdBindPipeline) X(vkCmdBindDescriptorSets) X(vkCmdSetViewport) \
    X(vkCmdSetScissor) X(vkCmdDraw) X(vkCmdEndRenderPass) X(vkCmdCopyImageToBuffer) \
    X(vkCreateFence) X(vkDestroyFence) X(vkResetFences) X(vkQueueSubmit) X(vkWaitForFences) \
    X(vkDeviceWaitIdle)

#define DECLARE(name) static PFN_##name name;
GLOBAL_FUNCTIONS(DECLARE)
INSTANCE_FUNCTIONS(DECLARE)
DEVICE_FUNCTIONS(DECLARE)
#undef DECLARE

#define CHECK(call) do { \
    VkResult check_result = (call); \
    if (check_result != VK_SUCCESS) { \
        fprintf(stderr, "%s:%d: %s returned %d\n", __FILE__, __LINE__, #call, check_result); \
        exit(1); \
    } \
} while (0)

#define LOAD_WITH(getter, owner, name) do { \
    name = (PFN_##name)(getter(owner, #name)); \
    if (!name) { fprintf(stderr, "missing Vulkan entry point %s\n", #name); exit(1); } \
} while (0)

struct context {
    VkInstance instance;
    VkPhysicalDevice physical;
    VkDevice device;
    VkQueue queue;
    VkPhysicalDeviceMemoryProperties memory;
};

struct buffer {
    VkBuffer handle;
    VkDeviceMemory memory;
};

struct image {
    VkImage handle;
    VkDeviceMemory memory;
    VkImageView view;
};

static uint64_t now_us(void) {
    struct timespec time;
    clock_gettime(CLOCK_MONOTONIC, &time);
    return (uint64_t)time.tv_sec * 1000000 + (uint64_t)time.tv_nsec / 1000;
}

static void load_vulkan(struct context *ctx) {
    LOAD_WITH(vk_icdGetInstanceProcAddr, VK_NULL_HANDLE, vkCreateInstance);
    VkApplicationInfo app = {
        .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO,
        .pApplicationName = "unios-compositor",
        .apiVersion = VK_API_VERSION_1_0,
    };
    VkInstanceCreateInfo instance_info = {
        .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO,
        .pApplicationInfo = &app,
    };
    CHECK(vkCreateInstance(&instance_info, NULL, &ctx->instance));
#define LOAD_INSTANCE(name) LOAD_WITH(vk_icdGetInstanceProcAddr, ctx->instance, name);
    INSTANCE_FUNCTIONS(LOAD_INSTANCE)
#undef LOAD_INSTANCE
    uint32_t count = 1;
    CHECK(vkEnumeratePhysicalDevices(ctx->instance, &count, &ctx->physical));
    if (count != 1) { fprintf(stderr, "expected one GPU, got %u\n", count); exit(1); }
    VkPhysicalDeviceProperties properties;
    vkGetPhysicalDeviceProperties(ctx->physical, &properties);
    printf("compositor: device %s\n", properties.deviceName);
    vkGetPhysicalDeviceMemoryProperties(ctx->physical, &ctx->memory);
    float priority = 1.0f;
    VkDeviceQueueCreateInfo queue_info = {
        .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO,
        .queueFamilyIndex = 0,
        .queueCount = 1,
        .pQueuePriorities = &priority,
    };
    VkDeviceCreateInfo device_info = {
        .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO,
        .queueCreateInfoCount = 1,
        .pQueueCreateInfos = &queue_info,
    };
    CHECK(vkCreateDevice(ctx->physical, &device_info, NULL, &ctx->device));
#define LOAD_DEVICE(name) LOAD_WITH(vkGetDeviceProcAddr, ctx->device, name);
    DEVICE_FUNCTIONS(LOAD_DEVICE)
#undef LOAD_DEVICE
    vkGetDeviceQueue(ctx->device, 0, 0, &ctx->queue);
}

static uint32_t memory_type(struct context *ctx, uint32_t bits, VkMemoryPropertyFlags wanted) {
    for (uint32_t i = 0; i < ctx->memory.memoryTypeCount; ++i) {
        if ((bits & (1u << i)) && (ctx->memory.memoryTypes[i].propertyFlags & wanted) == wanted) return i;
    }
    fprintf(stderr, "no memory type for flags %#x\n", wanted);
    exit(1);
}

static struct buffer make_buffer(struct context *ctx, VkDeviceSize size, VkBufferUsageFlags usage,
                                 VkMemoryPropertyFlags properties) {
    struct buffer result = {0};
    VkBufferCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO,
        .size = size,
        .usage = usage,
        .sharingMode = VK_SHARING_MODE_EXCLUSIVE,
    };
    CHECK(vkCreateBuffer(ctx->device, &info, NULL, &result.handle));
    VkMemoryRequirements requirements;
    vkGetBufferMemoryRequirements(ctx->device, result.handle, &requirements);
    VkMemoryAllocateInfo allocation = {
        .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO,
        .allocationSize = requirements.size,
        .memoryTypeIndex = memory_type(ctx, requirements.memoryTypeBits, properties),
    };
    CHECK(vkAllocateMemory(ctx->device, &allocation, NULL, &result.memory));
    CHECK(vkBindBufferMemory(ctx->device, result.handle, result.memory, 0));
    return result;
}

static struct image make_image(struct context *ctx, uint32_t width, uint32_t height, VkImageUsageFlags usage) {
    struct image result = {0};
    VkImageCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO,
        .imageType = VK_IMAGE_TYPE_2D,
        .format = VK_FORMAT_R8G8B8A8_UNORM,
        .extent = {width, height, 1},
        .mipLevels = 1,
        .arrayLayers = 1,
        .samples = VK_SAMPLE_COUNT_1_BIT,
        .tiling = VK_IMAGE_TILING_OPTIMAL,
        .usage = usage,
        .sharingMode = VK_SHARING_MODE_EXCLUSIVE,
        .initialLayout = VK_IMAGE_LAYOUT_UNDEFINED,
    };
    CHECK(vkCreateImage(ctx->device, &info, NULL, &result.handle));
    VkMemoryRequirements requirements;
    vkGetImageMemoryRequirements(ctx->device, result.handle, &requirements);
    VkMemoryAllocateInfo allocation = {
        .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO,
        .allocationSize = requirements.size,
        .memoryTypeIndex = memory_type(ctx, requirements.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT),
    };
    CHECK(vkAllocateMemory(ctx->device, &allocation, NULL, &result.memory));
    CHECK(vkBindImageMemory(ctx->device, result.handle, result.memory, 0));
    VkImageViewCreateInfo view = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO,
        .image = result.handle,
        .viewType = VK_IMAGE_VIEW_TYPE_2D,
        .format = VK_FORMAT_R8G8B8A8_UNORM,
        .subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1},
    };
    CHECK(vkCreateImageView(ctx->device, &view, NULL, &result.view));
    return result;
}

static VkCommandBuffer begin_commands(struct context *ctx, VkCommandPool pool) {
    VkCommandBuffer command;
    VkCommandBufferAllocateInfo allocation = {
        .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO,
        .commandPool = pool,
        .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY,
        .commandBufferCount = 1,
    };
    CHECK(vkAllocateCommandBuffers(ctx->device, &allocation, &command));
    VkCommandBufferBeginInfo begin = {
        .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO,
        .flags = VK_COMMAND_BUFFER_USAGE_SIMULTANEOUS_USE_BIT,
    };
    CHECK(vkBeginCommandBuffer(command, &begin));
    return command;
}

static void submit_wait(struct context *ctx, VkCommandBuffer command, VkFence fence) {
    CHECK(vkResetFences(ctx->device, 1, &fence));
    VkSubmitInfo submit = {
        .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO,
        .commandBufferCount = 1,
        .pCommandBuffers = &command,
    };
    CHECK(vkQueueSubmit(ctx->queue, 1, &submit, fence));
    CHECK(vkWaitForFences(ctx->device, 1, &fence, VK_TRUE, UINT64_MAX));
}

static void fill_background(uint8_t *pixels) {
    for (uint32_t y = 0; y < H; ++y) {
        for (uint32_t x = 0; x < W; ++x) {
            uint8_t *pixel = pixels + (y * W + x) * 4;
            pixel[0] = y >= H / 2 ? 255 : 0;
            pixel[1] = x >= W / 2 ? 255 : 0;
            pixel[2] = y < H / 2 && x < W / 2 ? 255 : 0;
            pixel[3] = 255;
        }
    }
}

static void fill_layer(uint8_t *pixels) {
    for (uint32_t y = 0; y < LAYER_H; ++y) {
        for (uint32_t x = 0; x < LAYER_W; ++x) {
            uint8_t *pixel = pixels + (y * LAYER_W + x) * 4;
            const int red = ((x + y) & 1) == 0;
            pixel[0] = red ? 128 : 0;
            pixel[1] = red ? 0 : 128;
            pixel[2] = 0;
            pixel[3] = 128;
        }
    }
}

static void expected_pixel(uint32_t x, uint32_t y, uint8_t expected[4]) {
    expected[0] = y >= H / 2 ? 255 : 0;
    expected[1] = x >= W / 2 ? 255 : 0;
    expected[2] = y < H / 2 && x < W / 2 ? 255 : 0;
    expected[3] = 255;
    if (x < LAYER_X || x >= LAYER_X + LAYER_W || y < LAYER_Y || y >= LAYER_Y + LAYER_H) return;
    const int red = (((x - LAYER_X) + (y - LAYER_Y)) & 1) == 0;
    expected[0] = (red ? 128 : 0) + expected[0] * 127 / 255;
    expected[1] = (red ? 0 : 128) + expected[1] * 127 / 255;
    expected[2] = expected[2] * 127 / 255;
}

static int compare_u64(const void *left, const void *right) {
    const uint64_t a = *(const uint64_t *)left;
    const uint64_t b = *(const uint64_t *)right;
    return a < b ? -1 : a > b;
}

static void print_sample(const uint8_t *pixels, uint32_t x, uint32_t y, int comma) {
    const uint8_t *pixel = pixels + (y * W + x) * 4;
    printf("%s{\"x\":%u,\"y\":%u,\"rgba\":\"%02x%02x%02x%02x\"}", comma ? "," : "", x, y,
           pixel[0], pixel[1], pixel[2], pixel[3]);
}

int main(void) {
    struct context ctx = {0};
    load_vulkan(&ctx);

    const VkDeviceSize background_bytes = W * H * 4;
    const VkDeviceSize layer_bytes = LAYER_W * LAYER_H * 4;
    struct buffer background_upload = make_buffer(&ctx, background_bytes, VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
        VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
    struct buffer layer_upload = make_buffer(&ctx, layer_bytes, VK_BUFFER_USAGE_TRANSFER_SRC_BIT,
        VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
    struct buffer readback = make_buffer(&ctx, background_bytes, VK_BUFFER_USAGE_TRANSFER_DST_BIT,
        VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
    uint8_t *mapped;
    CHECK(vkMapMemory(ctx.device, background_upload.memory, 0, background_bytes, 0, (void **)&mapped));
    fill_background(mapped);
    vkUnmapMemory(ctx.device, background_upload.memory);
    CHECK(vkMapMemory(ctx.device, layer_upload.memory, 0, layer_bytes, 0, (void **)&mapped));
    fill_layer(mapped);
    vkUnmapMemory(ctx.device, layer_upload.memory);

    struct image background = make_image(&ctx, W, H, VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT);
    struct image layer = make_image(&ctx, LAYER_W, LAYER_H, VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT);
    struct image output = make_image(&ctx, W, H, VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT);

    VkCommandPoolCreateInfo pool_info = {
        .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO,
        .queueFamilyIndex = 0,
    };
    VkCommandPool pool;
    CHECK(vkCreateCommandPool(ctx.device, &pool_info, NULL, &pool));
    VkFenceCreateInfo fence_info = {.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
    VkFence fence;
    CHECK(vkCreateFence(ctx.device, &fence_info, NULL, &fence));

    VkCommandBuffer upload = begin_commands(&ctx, pool);
    VkImageMemoryBarrier to_copy[2] = {
        {.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER, .srcAccessMask = 0,
         .dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT, .oldLayout = VK_IMAGE_LAYOUT_UNDEFINED,
         .newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, .srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED,
         .dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED, .image = background.handle,
         .subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1}},
        {.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER, .srcAccessMask = 0,
         .dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT, .oldLayout = VK_IMAGE_LAYOUT_UNDEFINED,
         .newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, .srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED,
         .dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED, .image = layer.handle,
         .subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1}},
    };
    vkCmdPipelineBarrier(upload, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0,
                         0, NULL, 0, NULL, 2, to_copy);
    VkBufferImageCopy background_copy = {
        .imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1},
        .imageExtent = {W, H, 1},
    };
    VkBufferImageCopy layer_copy = {
        .imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1},
        .imageExtent = {LAYER_W, LAYER_H, 1},
    };
    vkCmdCopyBufferToImage(upload, background_upload.handle, background.handle,
                           VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &background_copy);
    vkCmdCopyBufferToImage(upload, layer_upload.handle, layer.handle,
                           VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &layer_copy);
    VkImageMemoryBarrier to_sample[2] = {to_copy[0], to_copy[1]};
    for (int i = 0; i < 2; ++i) {
        to_sample[i].srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
        to_sample[i].dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
        to_sample[i].oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
        to_sample[i].newLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
    }
    vkCmdPipelineBarrier(upload, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT, 0,
                         0, NULL, 0, NULL, 2, to_sample);
    CHECK(vkEndCommandBuffer(upload));
    submit_wait(&ctx, upload, fence);

    VkSamplerCreateInfo sampler_info = {
        .sType = VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO,
        .magFilter = VK_FILTER_NEAREST,
        .minFilter = VK_FILTER_NEAREST,
        .mipmapMode = VK_SAMPLER_MIPMAP_MODE_NEAREST,
        .addressModeU = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE,
        .addressModeV = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE,
        .addressModeW = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE,
        .maxLod = 1.0f,
    };
    VkSampler sampler;
    CHECK(vkCreateSampler(ctx.device, &sampler_info, NULL, &sampler));
    VkDescriptorSetLayoutBinding descriptor_binding = {
        .binding = 0,
        .descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER,
        .descriptorCount = 1,
        .stageFlags = VK_SHADER_STAGE_FRAGMENT_BIT,
    };
    VkDescriptorSetLayoutCreateInfo descriptor_layout_info = {
        .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO,
        .bindingCount = 1,
        .pBindings = &descriptor_binding,
    };
    VkDescriptorSetLayout descriptor_layout;
    CHECK(vkCreateDescriptorSetLayout(ctx.device, &descriptor_layout_info, NULL, &descriptor_layout));
    VkDescriptorPoolSize descriptor_pool_size = {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, 2};
    VkDescriptorPoolCreateInfo descriptor_pool_info = {
        .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO,
        .maxSets = 2,
        .poolSizeCount = 1,
        .pPoolSizes = &descriptor_pool_size,
    };
    VkDescriptorPool descriptor_pool;
    CHECK(vkCreateDescriptorPool(ctx.device, &descriptor_pool_info, NULL, &descriptor_pool));
    VkDescriptorSetLayout layouts[2] = {descriptor_layout, descriptor_layout};
    VkDescriptorSetAllocateInfo descriptor_allocation = {
        .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO,
        .descriptorPool = descriptor_pool,
        .descriptorSetCount = 2,
        .pSetLayouts = layouts,
    };
    VkDescriptorSet sets[2];
    CHECK(vkAllocateDescriptorSets(ctx.device, &descriptor_allocation, sets));
    VkDescriptorImageInfo image_info[2] = {
        {.sampler = sampler, .imageView = background.view, .imageLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL},
        {.sampler = sampler, .imageView = layer.view, .imageLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL},
    };
    VkWriteDescriptorSet writes[2] = {
        {.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = sets[0], .dstBinding = 0,
         .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, .pImageInfo = &image_info[0]},
        {.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = sets[1], .dstBinding = 0,
         .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, .pImageInfo = &image_info[1]},
    };
    vkUpdateDescriptorSets(ctx.device, 2, writes, 0, NULL);

    VkAttachmentDescription attachment = {
        .format = VK_FORMAT_R8G8B8A8_UNORM,
        .samples = VK_SAMPLE_COUNT_1_BIT,
        .loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR,
        .storeOp = VK_ATTACHMENT_STORE_OP_STORE,
        .stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE,
        .stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE,
        .initialLayout = VK_IMAGE_LAYOUT_UNDEFINED,
        .finalLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL,
    };
    VkAttachmentReference attachment_reference = {0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL};
    VkSubpassDescription subpass = {
        .pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS,
        .colorAttachmentCount = 1,
        .pColorAttachments = &attachment_reference,
    };
    VkRenderPassCreateInfo render_pass_info = {
        .sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO,
        .attachmentCount = 1,
        .pAttachments = &attachment,
        .subpassCount = 1,
        .pSubpasses = &subpass,
    };
    VkRenderPass render_pass;
    CHECK(vkCreateRenderPass(ctx.device, &render_pass_info, NULL, &render_pass));
    VkFramebufferCreateInfo framebuffer_info = {
        .sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO,
        .renderPass = render_pass,
        .attachmentCount = 1,
        .pAttachments = &output.view,
        .width = W,
        .height = H,
        .layers = 1,
    };
    VkFramebuffer framebuffer;
    CHECK(vkCreateFramebuffer(ctx.device, &framebuffer_info, NULL, &framebuffer));
    VkPipelineLayoutCreateInfo pipeline_layout_info = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO,
        .setLayoutCount = 1,
        .pSetLayouts = &descriptor_layout,
    };
    VkPipelineLayout pipeline_layout;
    CHECK(vkCreatePipelineLayout(ctx.device, &pipeline_layout_info, NULL, &pipeline_layout));
    VkShaderModuleCreateInfo vertex_module_info = {
        .sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO,
        .codeSize = compositor_vert_spv_len,
        .pCode = (const uint32_t *)compositor_vert_spv,
    };
    VkShaderModuleCreateInfo fragment_module_info = {
        .sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO,
        .codeSize = compositor_frag_spv_len,
        .pCode = (const uint32_t *)compositor_frag_spv,
    };
    VkShaderModule vertex_module, fragment_module;
    CHECK(vkCreateShaderModule(ctx.device, &vertex_module_info, NULL, &vertex_module));
    CHECK(vkCreateShaderModule(ctx.device, &fragment_module_info, NULL, &fragment_module));
    VkPipelineShaderStageCreateInfo stages[2] = {
        {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_VERTEX_BIT,
         .module = vertex_module, .pName = "main"},
        {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_FRAGMENT_BIT,
         .module = fragment_module, .pName = "main"},
    };
    VkPipelineVertexInputStateCreateInfo vertex_input = {.sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO};
    VkPipelineInputAssemblyStateCreateInfo assembly = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO,
        .topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST,
    };
    VkPipelineViewportStateCreateInfo viewport_state = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO,
        .viewportCount = 1,
        .scissorCount = 1,
    };
    VkPipelineRasterizationStateCreateInfo rasterization = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO,
        .polygonMode = VK_POLYGON_MODE_FILL,
        .cullMode = VK_CULL_MODE_NONE,
        .frontFace = VK_FRONT_FACE_CLOCKWISE,
        .lineWidth = 1.0f,
    };
    VkPipelineMultisampleStateCreateInfo multisample = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO,
        .rasterizationSamples = VK_SAMPLE_COUNT_1_BIT,
    };
    VkDynamicState dynamic_states[2] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR};
    VkPipelineDynamicStateCreateInfo dynamic = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO,
        .dynamicStateCount = 2,
        .pDynamicStates = dynamic_states,
    };
    VkPipelineColorBlendAttachmentState blends[2] = {
        {.colorWriteMask = 0xf},
        {.blendEnable = VK_TRUE, .srcColorBlendFactor = VK_BLEND_FACTOR_ONE,
         .dstColorBlendFactor = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA, .colorBlendOp = VK_BLEND_OP_ADD,
         .srcAlphaBlendFactor = VK_BLEND_FACTOR_ONE, .dstAlphaBlendFactor = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA,
         .alphaBlendOp = VK_BLEND_OP_ADD, .colorWriteMask = 0xf},
    };
    VkPipeline pipelines[2];
    for (int i = 0; i < 2; ++i) {
        VkPipelineColorBlendStateCreateInfo blend_state = {
            .sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO,
            .attachmentCount = 1,
            .pAttachments = &blends[i],
        };
        VkGraphicsPipelineCreateInfo pipeline_info = {
            .sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO,
            .stageCount = 2,
            .pStages = stages,
            .pVertexInputState = &vertex_input,
            .pInputAssemblyState = &assembly,
            .pViewportState = &viewport_state,
            .pRasterizationState = &rasterization,
            .pMultisampleState = &multisample,
            .pColorBlendState = &blend_state,
            .pDynamicState = &dynamic,
            .layout = pipeline_layout,
            .renderPass = render_pass,
        };
        CHECK(vkCreateGraphicsPipelines(ctx.device, VK_NULL_HANDLE, 1, &pipeline_info, NULL, &pipelines[i]));
    }
    vkDestroyShaderModule(ctx.device, fragment_module, NULL);
    vkDestroyShaderModule(ctx.device, vertex_module, NULL);

    VkCommandBuffer frame = begin_commands(&ctx, pool);
    VkClearValue clear = {.color = {.float32 = {0, 0, 0, 1}}};
    VkRenderPassBeginInfo render_begin = {
        .sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO,
        .renderPass = render_pass,
        .framebuffer = framebuffer,
        .renderArea = {{0, 0}, {W, H}},
        .clearValueCount = 1,
        .pClearValues = &clear,
    };
    vkCmdBeginRenderPass(frame, &render_begin, VK_SUBPASS_CONTENTS_INLINE);
    VkViewport background_viewport = {0, 0, W, H, 0, 1};
    VkRect2D background_scissor = {{0, 0}, {W, H}};
    vkCmdSetViewport(frame, 0, 1, &background_viewport);
    vkCmdSetScissor(frame, 0, 1, &background_scissor);
    vkCmdBindPipeline(frame, VK_PIPELINE_BIND_POINT_GRAPHICS, pipelines[0]);
    vkCmdBindDescriptorSets(frame, VK_PIPELINE_BIND_POINT_GRAPHICS, pipeline_layout, 0, 1, &sets[0], 0, NULL);
    vkCmdDraw(frame, 3, 1, 0, 0);
    VkViewport layer_viewport = {LAYER_X, LAYER_Y, LAYER_W, LAYER_H, 0, 1};
    VkRect2D layer_scissor = {{LAYER_X, LAYER_Y}, {LAYER_W, LAYER_H}};
    vkCmdSetViewport(frame, 0, 1, &layer_viewport);
    vkCmdSetScissor(frame, 0, 1, &layer_scissor);
    vkCmdBindPipeline(frame, VK_PIPELINE_BIND_POINT_GRAPHICS, pipelines[1]);
    vkCmdBindDescriptorSets(frame, VK_PIPELINE_BIND_POINT_GRAPHICS, pipeline_layout, 0, 1, &sets[1], 0, NULL);
    vkCmdDraw(frame, 3, 1, 0, 0);
    vkCmdEndRenderPass(frame);
    VkBufferImageCopy readback_copy = {
        .imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1},
        .imageExtent = {W, H, 1},
    };
    vkCmdCopyImageToBuffer(frame, output.handle, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL,
                           readback.handle, 1, &readback_copy);
    CHECK(vkEndCommandBuffer(frame));

    uint64_t start = now_us();
    submit_wait(&ctx, frame, fence);
    uint64_t first_frame_us = now_us() - start;
    for (int i = 0; i < 3; ++i) submit_wait(&ctx, frame, fence);
    uint64_t times[MEASURED_FRAMES];
    for (int i = 0; i < MEASURED_FRAMES; ++i) {
        start = now_us();
        submit_wait(&ctx, frame, fence);
        times[i] = now_us() - start;
    }
    qsort(times, MEASURED_FRAMES, sizeof(times[0]), compare_u64);

    CHECK(vkMapMemory(ctx.device, readback.memory, 0, background_bytes, 0, (void **)&mapped));
    uint32_t mismatches = 0;
    uint64_t hash = UINT64_C(0xcbf29ce484222325);
    for (uint32_t y = 0; y < H; ++y) {
        for (uint32_t x = 0; x < W; ++x) {
            uint8_t expected[4];
            expected_pixel(x, y, expected);
            const uint8_t *actual = mapped + (y * W + x) * 4;
            if (memcmp(actual, expected, 4) != 0) {
                if (mismatches < 8) {
                    fprintf(stderr, "pixel %u,%u got %02x%02x%02x%02x expected %02x%02x%02x%02x\n", x, y,
                            actual[0], actual[1], actual[2], actual[3],
                            expected[0], expected[1], expected[2], expected[3]);
                }
                ++mismatches;
            }
            for (int channel = 0; channel < 4; ++channel) {
                hash ^= actual[channel];
                hash *= UINT64_C(0x100000001b3);
            }
        }
    }
    printf("RESULT {\"width\":%d,\"height\":%d,\"frames\":%d,\"mismatches\":%u,"
           "\"hash\":\"%016" PRIx64 "\",\"samples\":[", W, H, MEASURED_FRAMES, mismatches, hash);
    print_sample(mapped, 1, 1, 0);
    print_sample(mapped, 62, 1, 1);
    print_sample(mapped, 1, 62, 1);
    print_sample(mapped, 62, 62, 1);
    print_sample(mapped, 16, 20, 1);
    print_sample(mapped, 17, 20, 1);
    print_sample(mapped, 17, 32, 1);
    printf("],\"firstFrameUs\":%" PRIu64 ",\"steady\":{\"p50Us\":%" PRIu64 ",\"p95Us\":%" PRIu64
           ",\"minUs\":%" PRIu64 ",\"maxUs\":%" PRIu64 "}}\n",
           first_frame_us, times[MEASURED_FRAMES / 2], times[(MEASURED_FRAMES * 95 + 99) / 100 - 1],
           times[0], times[MEASURED_FRAMES - 1]);
    vkUnmapMemory(ctx.device, readback.memory);

    CHECK(vkDeviceWaitIdle(ctx.device));
    vkDestroyPipeline(ctx.device, pipelines[1], NULL);
    vkDestroyPipeline(ctx.device, pipelines[0], NULL);
    vkDestroyPipelineLayout(ctx.device, pipeline_layout, NULL);
    vkDestroyFramebuffer(ctx.device, framebuffer, NULL);
    vkDestroyRenderPass(ctx.device, render_pass, NULL);
    vkDestroyDescriptorPool(ctx.device, descriptor_pool, NULL);
    vkDestroyDescriptorSetLayout(ctx.device, descriptor_layout, NULL);
    vkDestroySampler(ctx.device, sampler, NULL);
    vkDestroyFence(ctx.device, fence, NULL);
    vkDestroyCommandPool(ctx.device, pool, NULL);
    struct image images[3] = {background, layer, output};
    for (int i = 0; i < 3; ++i) {
        vkDestroyImageView(ctx.device, images[i].view, NULL);
        vkDestroyImage(ctx.device, images[i].handle, NULL);
        vkFreeMemory(ctx.device, images[i].memory, NULL);
    }
    struct buffer buffers[3] = {background_upload, layer_upload, readback};
    for (int i = 0; i < 3; ++i) {
        vkDestroyBuffer(ctx.device, buffers[i].handle, NULL);
        vkFreeMemory(ctx.device, buffers[i].memory, NULL);
    }
    vkDestroyDevice(ctx.device, NULL);
    vkDestroyInstance(ctx.instance, NULL);
    return mismatches ? 1 : 0;
}
