// Prints the panel's scale statements as a Darwin process reads them from IOKit.
typedef unsigned long word;
typedef unsigned u32;
extern word darwin_call(word number, word a, word b, word c, word d, word e, word f);

void *memset(void *destination, int value, unsigned long n) {
  volatile char *p = destination;
  while (n--) *p++ = (char)value;
  return destination;
}

static word mach_msg(u32 *buf, u32 send, u32 receive, u32 reply) {
  return darwin_call(-31, (word)buf, 3 | 0x100, send, receive, reply, 3000);
}

static u32 cstring(u32 *msg, u32 at, const char *s) {
  u32 n = 0;
  while (s[n]) n++;
  n++;
  msg[at] = 0;
  msg[at + 1] = n;
  char *out = (char *)&msg[at + 2];
  for (u32 i = 0; i < n; i++) out[i] = s[i];
  return at + 2 + (n + 3) / 4;
}

static u32 io_main(void) {
  u32 host = darwin_call(-29, 0, 0, 0, 0, 0, 0), reply = darwin_call(-26, 0, 0, 0, 0, 0, 0);
  u32 msg[64] = {0x1513, 24, host, reply, 0, 205};
  if (mach_msg(msg, 24, sizeof msg, reply) || !(msg[0] & 0x80000000u) || msg[6] != 1) return 0;
  return msg[7];
}

static u32 entry(u32 main, const char *path) {
  u32 reply = darwin_call(-26, 0, 0, 0, 0, 0, 0);
  u32 msg[256] = {0x1513, 0, main, reply, 0, 2809, 0, 0x100};
  u32 words = cstring(msg, 8, path);
  msg[1] = words * 4;
  if (mach_msg(msg, msg[1], sizeof msg, reply) || !(msg[0] & 0x80000000u) || msg[6] != 1) return 0;
  return msg[7];
}

static int property(u32 object, const char *name, u32 *out, u32 capacity) {
  u32 reply = darwin_call(-26, 0, 0, 0, 0, 0, 0);
  u32 msg[256] = {0x1513, 0, object, reply, 0, 2812, 0, 0x100};
  u32 words = cstring(msg, 8, name);
  msg[words] = capacity * 4;
  msg[1] = (words + 1) * 4;
  if (mach_msg(msg, msg[1], sizeof msg, reply) || msg[8]) return -1;
  u32 n = msg[9] / 4;
  for (u32 i = 0; i < n && i < capacity; i++) out[i] = msg[10 + i];
  return (int)n;
}

struct text {
  char line[256];
  u32 used;
};

static void put(struct text *t, const char *s) {
  while (*s) t->line[t->used++] = *s++;
}

static void number(struct text *t, u32 v) {
  char digits[12];
  int n = 0;
  do digits[n++] = (char)('0' + v % 10); while (v /= 10);
  while (n) t->line[t->used++] = digits[--n];
}

static int report(struct text *t, u32 main, const char *path, const char *name) {
  u32 object = entry(main, path), values[4];
  int n = object ? property(object, name, values, 4) : -1;
  if (n < 0) return 1;
  put(t, path);
  put(t, " ");
  put(t, name);
  for (int i = 0; i < n; i++) {
    put(t, " ");
    number(t, values[i]);
  }
  put(t, "\n");
  return 0;
}

int exchange(void) {
  u32 main = io_main();
  if (!main) return 90;
  struct text t = {.used = 0};
  int failed = report(&t, main, "IODeviceTree:/chosen", "display-scale") |
               report(&t, main, "IODeviceTree:/product", "artwork-scale-factor") |
               report(&t, main, "IODeviceTree:/product", "display-corner-radius") |
               report(&t, main, "IODeviceTree:/arm-io/disp0", "dot-pitch");
  darwin_call(4, 1, (word)t.line, t.used, 0, 0, 0);
  return failed ? 91 : 0;
}
