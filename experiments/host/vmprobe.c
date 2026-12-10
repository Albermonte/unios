#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>
#define G (1024UL * 1024 * 1024)
static int cow = 7;
int main(void) {
  int rc = 0, st = 0, fd = memfd_create("arena", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, 8 * G) != 0)
    return 1;
  size_t n = 8 * G;
  unsigned char *arena = mmap(0, n, 3, MAP_SHARED, fd, 0);
  if (arena == MAP_FAILED)
    return 2;
  arena[0] = 1;
  arena[n - 1] = 2;
  unsigned char *at = (unsigned char *)0x600000000UL;
  if (mremap(arena, 0, 4096, MREMAP_FIXED | MREMAP_MAYMOVE, at) != at)
    return 3;
  at[0] = 4;
  if (arena[0] != 4)
    return 4;
  unsigned char *comm =
      mmap((void *)0xfffffc000UL, 16384, 3,
           MAP_FIXED_NOREPLACE | MAP_ANONYMOUS | MAP_PRIVATE, -1, 0);
  if (comm != (void *)0xfffffc000UL)
    return 5;
  comm[16383] = 77;
  printf("page=%ld arena=8GiB first=%u last=%u commpage_last=%u alias=%u\n",
         sysconf(_SC_PAGESIZE), arena[0], arena[n - 1], comm[16383], at[0]);
  int p[2], r[2];
  if (pipe(p) || pipe(r))
    return 6;
  pid_t child = fork();
  if (child < 0)
    return 7;
  if (!child) {
    cow = 22;
    arena[0] = 10;
    write(r[1], "r", 1);
    char c;
    read(p[0], &c, 1);
    _exit(cow == 33 ? 0 : 8);
  }
  char c;
  read(r[0], &c, 1);
  int v = 0;
  struct iovec local = {&v, 4}, remote = {&cow, 4};
  long nr = syscall(SYS_process_vm_readv, child, &local, 1, &remote, 1, 0);
  int cv = v;
  v = 33;
  long nw = syscall(SYS_process_vm_writev, child, &local, 1, &remote, 1, 0);
  write(p[1], "x", 1);
  waitpid(child, &st, 0);
  printf("child_read=%ld child_value=%d child_write=%ld parent_cow=%d "
         "shared_byte=%u wait=%d\n",
         nr, cv, nw, cow, arena[0], st);
  if (nr != 4 || cv != 22 || nw != 4 || cow != 7 || arena[0] != 10 || st)
    rc = 1;
  long high = 0x800000004000UL;
  char *ptr = mmap((void *)high, 4096, 3,
                   MAP_FIXED_NOREPLACE | MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (ptr != (void *)high)
    return 9;
  *ptr = 55;
  printf("high_addr=%p high_value=%d\n", ptr, *ptr);
  int ready[2], go[2], count = 0, errno_fork = 0;
  pipe(ready);
  pipe(go);
  for (; count < 200; count++) {
    pid_t k = fork();
    if (k < 0) {
      errno_fork = errno;
      break;
    }
    if (!k) {
      close(go[1]);
      write(ready[1], "r", 1);
      read(go[0], &c, 1);
      _exit(0);
    }
  }
  for (int i = 0; i < count; i++)
    read(ready[0], &c, 1);
  close(go[1]);
  int reaped = 0;
  while (wait(&st) > 0)
    if (!st)
      reaped++;
  printf("parked_children=%d reaped_ok=%d errno_fork=%d\n", count, reaped,
         errno_fork);
  return rc || count != 200 || reaped != 200;
}
