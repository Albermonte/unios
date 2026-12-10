// Builds against iDroid's hostlink.cpp to exercise its real socket and pixel conversion.
#include "hostlink.h"
#if __has_include("battery.h")
#include "battery.h"
namespace idroid::battery {
void report(const Report&) {}
}
#endif
#include <cstdarg>
#include <cstdio>
#include <pthread.h>
#include <unistd.h>

namespace idroid {
int create_host_thread(pthread_t* t, const pthread_attr_t* a, void* (*main)(void*), void* arg) {
    return pthread_create(t, a, main, arg);
}
void logf(const char* fmt, ...) {
    va_list args;
    va_start(args, fmt);
    vfprintf(stderr, fmt, args);
    va_end(args);
    fputc('\n', stderr);
}
}

namespace panel = idroid::hostlink;
constexpr unsigned width = 64, height = 96;
static uint32_t pixels[height][width];
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

void input(const panel::Input& event) {
    if (event.kind == panel::Input::kDisconnected) return;
    if (event.kind == panel::Input::kTouch) {
        fprintf(stderr, "CONTROL touch finger=%u phase=%u x=%.2f y=%.2f\n", event.a, event.b, event.x, event.y);
    } else {
        fprintf(stderr, "CONTROL key usage=%x down=%u\n", event.a, event.b);
        if (event.a == 0x0c0040 && !event.b) {
            pthread_mutex_lock(&lock);
            pixels[0][0] = 0xff34b769;
            pthread_mutex_unlock(&lock);
            panel::changed();
        }
    }
}

int main() {
    const char* marker = "/ios/panel-test-booted";
    fprintf(stderr, "CONTROL disk marker=%s\n", access(marker, F_OK) == 0 ? "present" : "absent");
    FILE* file = fopen(marker, "w");
    if (!file) return 1;
    fputs("booted\n", file);
    if (fclose(file) != 0) return 1;
    sync();
    for (auto& row : pixels) for (auto& pixel : row) pixel = 0xff804020;
    panel::set_scanout([](panel::Picture* p) {
        pthread_mutex_lock(&lock);
        *p = {reinterpret_cast<uint8_t*>(pixels), width, height, width * 4};
        return true;
    }, [] { pthread_mutex_unlock(&lock); });
    panel::set_input_sink(input);
    panel::start();
    for (;;) pause();
}
