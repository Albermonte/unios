// SPDX-License-Identifier: GPL-3.0-or-later
#include <IOKit/IOKitLib.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int main(void) {
    io_service_t service = IOServiceGetMatchingService(0, IOServiceMatching("AppleSMC"));
    if (!service) { puts("AppleSMC absent"); return 1; }
    io_connect_t conn;
    kern_return_t result = IOServiceOpen(service, mach_task_self(), 0, &conn);
    IOObjectRelease(service);
    if (result) { printf("IOServiceOpen %x\n", result); return 2; }

    uint8_t input[0xa8] = {0}, output[sizeof input];
    input[0x2a] = 8;
    size_t size = sizeof output;
    result = IOConnectCallStructMethod(conn, 2, input, sizeof input, output, &size);
    if (result || size != sizeof input || output[0x28] != 0xb8) return 3;
    input[0x2a] = 5;
    size = sizeof output;
    result = IOConnectCallStructMethod(conn, 2, input, sizeof input, output, &size);
    if (result || size != sizeof input || output[0x28] != 0x84) return 4;
    size = sizeof output;
    if (IOConnectCallStructMethod(conn, 2, input, sizeof input - 1, output, &size) != kIOReturnBadArgument) return 5;
    if (IOConnectCallScalarMethod(conn, 3, NULL, 0, NULL, NULL) != kIOReturnUnsupported) return 6;
    if (IOServiceClose(conn)) return 7;
    puts("AppleSMC empty enumeration, missing key, size and selector checks passed");
    return 0;
}
