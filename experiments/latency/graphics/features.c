#include <stdio.h>
#include <vulkan/vulkan.h>

extern PFN_vkVoidFunction vk_icdGetInstanceProcAddr(VkInstance instance, const char *name);

int main(void) {
    PFN_vkCreateInstance create = (PFN_vkCreateInstance)vk_icdGetInstanceProcAddr(NULL, "vkCreateInstance");
    VkInstanceCreateInfo info = { .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO };
    VkInstance instance;
    VkResult status = create(&info, NULL, &instance);
    if (status != VK_SUCCESS) {
        fprintf(stderr, "vkCreateInstance returned %d\n", status);
        return 2;
    }
    PFN_vkEnumeratePhysicalDevices enumerate = (PFN_vkEnumeratePhysicalDevices)vk_icdGetInstanceProcAddr(instance, "vkEnumeratePhysicalDevices");
    uint32_t count = 1;
    VkPhysicalDevice gpu;
    if (enumerate(instance, &count, &gpu) != VK_SUCCESS || count != 1) return 3;
    PFN_vkGetPhysicalDeviceProperties props = (PFN_vkGetPhysicalDeviceProperties)vk_icdGetInstanceProcAddr(instance, "vkGetPhysicalDeviceProperties");
    PFN_vkGetPhysicalDeviceFeatures2 features = (PFN_vkGetPhysicalDeviceFeatures2)vk_icdGetInstanceProcAddr(instance, "vkGetPhysicalDeviceFeatures2");
    if (!props || !features) return 4;
    VkPhysicalDeviceProperties p;
    VkPhysicalDeviceVulkan12Features v12 = { .sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES };
    VkPhysicalDeviceFeatures2 f = { .sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2, .pNext = &v12 };
    props(gpu, &p);
    features(gpu, &f);
    printf("%s Vulkan %u.%u.%u shaderInt64=%u bufferDeviceAddress=%u descriptorIndexing=%u timelineSemaphore=%u\n",
           p.deviceName, VK_API_VERSION_MAJOR(p.apiVersion), VK_API_VERSION_MINOR(p.apiVersion), VK_API_VERSION_PATCH(p.apiVersion),
           f.features.shaderInt64, v12.bufferDeviceAddress, v12.descriptorIndexing, v12.timelineSemaphore);
    PFN_vkDestroyInstance destroy = (PFN_vkDestroyInstance)vk_icdGetInstanceProcAddr(instance, "vkDestroyInstance");
    destroy(instance, NULL);
    return 0;
}
