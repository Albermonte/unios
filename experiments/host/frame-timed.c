#define _GNU_SOURCE
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>
extern char code_begin[], code_end[];
static volatile unsigned bad, rounds;
static uintptr_t old_tls;
static inline uintptr_t tls(void) {
  uintptr_t p;
  asm volatile("mrs %0,tpidr_el0" : "=r"(p));
  return p;
}
static void sys_handler(int s, siginfo_t *si, void *v) {
  ucontext_t *uc = v;
  struct fpsimd_context *fp = (void *)uc->uc_mcontext.__reserved;
  if (uc->uc_mcontext.regs[18] != 0x1234 ||
      uc->uc_mcontext.regs[16] != 0x1234 || (uc->uc_mcontext.pstate >> 28) != 6)
    bad |= 1;
  if (fp->head.magic != FPSIMD_MAGIC ||
      memcmp(&fp->vregs[31], "ZZZZZZZZZZZZZZZZ", 16))
    bad |= 2;
  if (tls() != old_tls)
    bad |= 4;
  uc->uc_mcontext.regs[0] = 42;
  uc->uc_mcontext.regs[18] = 0x567;
  uc->uc_mcontext.pstate = 0x40000000;
  memset(&fp->vregs[31], 0xa5, 16);
  rounds++;
}
__attribute__((noinline)) static long direct_service(void) {
  asm volatile("" ::: "memory");
  return 42;
}
static uint64_t ns(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return 1000000000ull * t.tv_sec + t.tv_nsec;
}
int main(void) {
  old_tls = tls();
  void *p = mmap((void *)0x100000000ul, 16384, 3,
                 MAP_FIXED_NOREPLACE | MAP_ANONYMOUS | MAP_PRIVATE, -1, 0);
  if (p != (void *)0x100000000ul)
    return 1;
  memcpy(p, code_begin, code_end - code_begin);
  __builtin___clear_cache(p, (char *)p + (code_end - code_begin));
  if (mprotect(p, 16384, 5))
    return 2;
  static char stack[65536];
  stack_t ss = {.ss_sp = stack, .ss_size = sizeof(stack)};
  if (sigaltstack(&ss, 0))
    return 3;
  struct sigaction sa = {.sa_sigaction = sys_handler,
                         .sa_flags = SA_SIGINFO | SA_NODEFER | SA_ONSTACK};
  if (sigaction(SIGSYS, &sa, 0))
    return 4;
  struct sock_filter f[] = {
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS,
               offsetof(struct seccomp_data, instruction_pointer) + 4),
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 1, 0, 2),
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 16, 1, 0),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_TRAP),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)};
  struct sock_fprog prog = {.len = 5, .filter = f};
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) ||
      syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC,
              &prog))
    return 5;
  const int n = 100000;
  unsigned long sum = 0;
  uint64_t d = ns();
  for (int i = 0; i < n; i++)
    sum += direct_service();
  d = ns() - d;
  uint64_t l = ns();
  for (int i = 0; i < n; i++)
    sum += syscall(SYS_getpid);
  l = ns() - l;
  uint64_t fstart = ns();
  unsigned after = 0;
  for (int i = 0; i < 100000; i++)
    after += ((long (*)(void))p)();
  uint64_t ft = ns() - fstart;
  printf("direct_ns=%llu linux_getpid_ns=%llu checked_sigsys_ns=%llu sum=%lu\n",
         (unsigned long long)d / n, (unsigned long long)l / n,
         (unsigned long long)ft / n, sum);
  printf("saved_frame_bad=%u restored_frame_bad=%u rounds=%u\n", bad, after,
         rounds);
  return bad || after != 0 || rounds != 100000;
}
