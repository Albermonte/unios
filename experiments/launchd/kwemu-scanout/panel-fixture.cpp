// SPDX-License-Identifier: GPL-3.0-or-later
#include "battery.h"
#include "hostlink.h"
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
void battery::report(const Report&) {}
}

namespace panel = idroid::hostlink;
constexpr unsigned width = 1170, height = 2532, pitch = 1184;
static uint32_t pixels[height][pitch];
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

void input(const panel::Input& event) {
  if (event.kind == panel::Input::kTouch) {
    if (event.x == 0.25f && event.y == 0.75f) panel::power(event.b == 2);
  }
  if (event.kind == panel::Input::kKey && event.a == 0x0c0040 && !event.b) {
    pthread_mutex_lock(&lock);
    ++pixels[0][0];
    pthread_mutex_unlock(&lock);
    panel::changed();
  }
}

int main() {
  for (uint32_t y = 0; y < height; ++y) {
    for (uint32_t x = 0; x < pitch; ++x) {
      pixels[y][x] = (x & 255) << 16 | (y & 255) << 8 | ((x + y) & 255);
    }
  }
  panel::set_scanout([](panel::Picture* p) {
    pthread_mutex_lock(&lock);
    *p = {reinterpret_cast<uint8_t*>(pixels), width, height, pitch * 4};
    return true;
  }, [] { pthread_mutex_unlock(&lock); });
  panel::set_input_sink(input);
  panel::start();
  for (;;) pause();
}
