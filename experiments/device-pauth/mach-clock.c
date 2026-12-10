#include <stdint.h>

extern uint64_t darwin_call(uint64_t number, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);

static uint64_t absolute_ticks(void) {
    uint64_t counter;
    __asm__ volatile ("isb\n\tmrs %0, cntvct_el0\n\tisb" : "=r"(counter) :: "memory");
    return counter + *(volatile const uint64_t *)(uintptr_t)0xfffffc088ULL;
}

static uint64_t wall_us(void) {
    uint64_t tv[2] = {0, 0};
    if (darwin_call(116, (uintptr_t)tv, 0, 0, 0, 0, 0)) return 0;
    return tv[0] * 1000000 + tv[1];
}

static void print_us(uint64_t n) {
    char text[22];
    unsigned i = sizeof(text);
    text[--i] = '\n';
    do {
        text[--i] = '0' + n % 10;
        n /= 10;
    } while (n);
    darwin_call(4, 1, (uintptr_t)&text[i], sizeof(text) - i, 0, 0, 0);
}

int timer_probe(void) {
    uint32_t ratio[2];
    if (darwin_call(-89, (uintptr_t)ratio, 0, 0, 0, 0, 0) || !ratio[0] || !ratio[1]) return 75;
    uint64_t before_us = wall_us();
    uint64_t before = absolute_ticks();
    uint64_t deadline = before + 60000000ULL * ratio[1] / ratio[0];
    if (darwin_call(-90, deadline, 0, 0, 0, 0, 0)) return 76;
    uint64_t after = absolute_ticks();
    uint64_t after_us = wall_us();
    if (!before_us || after_us < before_us || after < before) return 77;
    uint64_t elapsed_us = (after - before) * ratio[0] / ratio[1] / 1000;
    print_us(after_us - before_us);
    print_us(elapsed_us);
    return after_us - before_us >= 59000 && elapsed_us >= 59000 ? 0 : 78;
}
