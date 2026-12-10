#define _GNU_SOURCE
#include <dirent.h>
#include <fcntl.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
struct target {
  const char *name;
  int first, last, pid;
};
static struct target targets[] = {{"lsd", 2, 3, 0},
                                  {"iconservicesage", 4, 5, 0},
                                  {"PerfPowerServic", 1, 1, 0}};
static void set_threads(struct target *t) {
  char dir[64];
  snprintf(dir, sizeof dir, "/proc/%d/task", t->pid);
  DIR *d = opendir(dir);
  if (!d) {
    t->pid = 0;
    return;
  }
  cpu_set_t mask;
  CPU_ZERO(&mask);
  for (int i = t->first; i <= t->last; i++)
    CPU_SET(i, &mask);
  for (struct dirent *e; (e = readdir(d));) {
    int tid = atoi(e->d_name);
    if (!tid)
      continue;
    cpu_set_t current;
    if (!sched_getaffinity(tid, sizeof current, &current) &&
        !CPU_EQUAL(&current, &mask))
      if (sched_setaffinity(tid, sizeof mask, &mask))
        perror("sched_setaffinity");
  }
  closedir(d);
}
int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  for (int tick = 0; tick < 600; tick++, sleep(1)) {
    int missing = 0;
    for (int i = 0; i < 3; i++)
      if (!targets[i].pid)
        missing++;
    if (missing) {
      DIR *proc = opendir("/proc");
      if (!proc)
        return 1;
      for (struct dirent *e; (e = readdir(proc));) {
        int pid = atoi(e->d_name);
        if (!pid)
          continue;
        char file[64], name[24];
        snprintf(file, sizeof file, "/proc/%d/comm", pid);
        int fd = open(file, O_RDONLY);
        if (fd < 0)
          continue;
        int n = read(fd, name, sizeof name - 1);
        close(fd);
        if (n < 1)
          continue;
        name[n] = 0;
        name[strcspn(name, "\n")] = 0;
        for (int i = 0; i < 3; i++)
          if (!targets[i].pid && !strcmp(name, targets[i].name)) {
            targets[i].pid = pid;
            printf("%s pid %d CPUs %d-%d\n", name, pid, targets[i].first,
                   targets[i].last);
          }
      }
      closedir(proc);
    }
    for (int i = 0; i < 3; i++)
      if (targets[i].pid)
        set_threads(&targets[i]);
  }
}
