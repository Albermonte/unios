#define _GNU_SOURCE
#include <errno.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <ucontext.h>
#include <unistd.h>
#define LO 0x100000000ull
#define ALT (64 * 1024)
static _Thread_local unsigned char stk[ALT] __attribute__((aligned(16)));
static _Thread_local unsigned bad, n;
static _Atomic unsigned go;
static long pid;
typedef long (*call)(void);
static call a, b;
static int alt(void) {
  stack_t ss = {.ss_sp = stk, .ss_size = ALT};
  return sigaltstack(&ss, 0);
}
static void sigsys(int s, siginfo_t *si, void *v) {
  ucontext_t *uc = v;
  uintptr_t sp = (uintptr_t)&uc;
  unsigned long expect = (n & 1) ? LO + 32 + 12 : LO + 12;
  if (s != SIGSYS || si->si_code != 1 || si->si_syscall != 172 ||
      si->si_arch != 0xc00000b7 || uc->uc_mcontext.pc != expect ||
      (uintptr_t)si->si_call_addr != expect)
    bad |= 1;
  if (uc->uc_mcontext.regs[16] != 0x1234 || uc->uc_mcontext.regs[8] != 172)
    bad |= 2;
  if (sp < (uintptr_t)stk || sp >= (uintptr_t)stk + ALT)
    bad |= 4;
  if (syscall(SYS_getpid) != pid)
    bad |= 8;
  uc->uc_mcontext.regs[0] = 42 + (n & 1);
  n++;
}
static int run(void) {
  for (int i = 0; i < 512; i++) {
    if (a() != 42 || b() != 43)
      return 16;
  }
  return bad;
}
static void *peer(void *unused) {
  if (alt())
    return (void *)256;
  while (!atomic_load(&go))
    sched_yield();
  return (void *)(uintptr_t)run();
}
int main(void) {
  pid = getpid();
  uint32_t *p = mmap((void *)LO, 16384, 3,
                     MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0);
  if ((uintptr_t)p != LO)
    return 100;
  for (int i = 0; i < 2; i++) {
    p[i * 8] = 0xd2801588;
    p[i * 8 + 1] = 0xd2824690;
    p[i * 8 + 2] = i ? 0xd4001001 : 0xd4000001;
    p[i * 8 + 3] = 0xd65f03c0;
  }
  __builtin___clear_cache((char *)p, (char *)(p + 12));
  if (mprotect(p, 16384, PROT_READ | PROT_EXEC))
    return 101;
  a = (call)p;
  b = (call)(p + 8);
  printf("before filter svc0=%ld svc80=%ld getpid=%ld\n", a(), b(), pid);
  if (a() != pid || b() != pid)
    return 102;
  struct sigaction sa = {.sa_sigaction = sigsys,
                         .sa_flags = SA_SIGINFO | SA_NODEFER | SA_ONSTACK};
  if (sigaction(SIGSYS, &sa, 0) || alt())
    return 103;
  pthread_t t;
  if (pthread_create(&t, 0, peer, 0))
    return 104;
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
    return 105;
  atomic_store(&go, 1);
  int mainbad = run();
  void *pb;
  pthread_join(t, &pb);
  printf("filtered svc0=42 svc80=43 main_calls=%u main_bad=%d "
         "existing_thread_bad=%zu linux_getpid_ok=%d\n",
         n, mainbad, (size_t)pb, syscall(SYS_getpid) == pid);
  return mainbad || pb || n != 1024;
}
