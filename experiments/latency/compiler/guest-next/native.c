// SPDX-License-Identifier: GPL-2.0-or-later
#include <stdio.h>

extern unsigned decode(void);

int main(void) {
    printf("%08x\n", decode());
    return 0;
}
