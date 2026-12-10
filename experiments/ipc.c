// Firmware-free Darwin ABI probe. The assembly entry returns here only on
// failure.
typedef unsigned long word;
typedef unsigned u32;
extern word darwin_call(word number, word a, word b, word c, word d, word e,
                        word f);
extern word darwin_fork(void); // Normalizes Darwin's child indicator in x1.
static word mach_msg(u32 *buf, u32 options, u32 send, u32 receive, u32 port) {
  return darwin_call(-31, (word)buf, options, send, receive, port, 3000);
}
static word simple(word number) {
  return darwin_call(number, 0, 0, 0, 0, 0, 0);
}
int exchange(void) {
  u32 receive = simple(-26), reply = simple(-26), task = simple(-28);
  if (!receive || !reply || !task)
    return 80;
  if (darwin_call(-21, task, receive, receive, 20, 0, 0))
    return 81;
  // task_set_special_port(bootstrap). One COPY_SEND port descriptor, NDR,
  // selector.
  u32 set[32] = {0x80001513, 52, task,      reply, 0, 3410, 1,
                 receive,    0,  19u << 16, 0,     0, 4};
  if (mach_msg(set, 3 | 0x100, 52, sizeof(set), reply) || set[5] != 3510 ||
      set[8])
    return 82;
  word pid = darwin_fork();
  if (!pid) {
    task = simple(-28);
    reply = simple(-26);
    u32 get[32] = {0x1513, 36, task, reply, 0, 3409, 0, 0, 4};
    if (mach_msg(get, 3 | 0x100, 36, sizeof(get), reply) || get[5] != 3509 ||
        get[6] != 1)
      return 83;
    u32 msg[7] = {19, 28, get[7], 0, 0, 4242, 0xdeadbeef};
    return mach_msg(msg, 1, sizeof(msg), 0, 0) ? 84 : 7;
  }
  u32 message[32] = {0};
  if (mach_msg(message, 2 | 0x100, 0, sizeof(message), receive))
    return 85;
  if (message[5] != 4242 || message[6] != 0xdeadbeef)
    return 86;
  u32 status = 0;
  if (darwin_call(7, pid, (word)&status, 0, 0, 0, 0) != pid ||
      status != (7 << 8))
    return 87;
  return 0;
}
