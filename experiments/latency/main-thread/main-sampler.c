#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static volatile sig_atomic_t stopped;
static void stop(int sig) { (void)sig; stopped = 1; }
static void fail(const char *msg) { perror(msg); exit(1); }

static uint64_t mono(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts)) fail("clock_gettime");
    return (uint64_t)ts.tv_sec * 1000000000 + ts.tv_nsec;
}
static uint64_t ticks(void) {
    uint64_t t;
    __asm__ volatile ("isb; mrs %0, cntvct_el0; isb" : "=r"(t) :: "memory");
    return t;
}

static int read_field(int fd, char *buf, size_t cap) {
    if (fd < 0) return -1;
    if (lseek(fd, 0, SEEK_SET) < 0) return -1;
    ssize_t n;
    do n = read(fd, buf, cap - 1); while (n < 0 && errno == EINTR && !stopped);
    if (n <= 0) return -1;
    buf[n] = 0;
    if (buf[n - 1] == '\n') buf[n - 1] = 0;
    return 0;
}

/* Keep the task directory open so PID reuse cannot redirect the capture. */
static int discover(const char *comm, int *pid) {
    DIR *proc = opendir("/proc");
    if (!proc) fail("/proc");
    int chosen = -1;
    struct dirent *e;
    while ((e = readdir(proc))) {
        if (!e->d_name[0] || e->d_name[strspn(e->d_name, "0123456789")]) continue;
        int n = atoi(e->d_name);
        char path[64], actual[128];
        snprintf(path, sizeof(path), "%d/task/%d", n, n);
        int task = openat(dirfd(proc), path, O_RDONLY | O_DIRECTORY);
        if (task < 0) continue;
        int fd = openat(task, "comm", O_RDONLY);
        bool match = !read_field(fd, actual, sizeof(actual)) && !strcmp(actual, comm);
        if (fd >= 0) close(fd);
        if (match) {
            if (chosen >= 0) { fprintf(stderr, "Multiple process leaders named %s\n", comm); exit(1); }
            chosen = task;
            *pid = n;
        } else close(task);
    }
    closedir(proc);
    return chosen;
}

static long positive(const char *s, long limit) {
    char *end;
    errno = 0;
    long v = strtol(s, &end, 10);
    if (errno || *end || v < 1 || v > limit) {
        fprintf(stderr, "Expected integer in [1,%ld], got %s\n", limit, s); exit(2);
    }
    return v;
}

static size_t words(char *s, char **out, size_t cap) {
    char *save = NULL;
    size_t n = 0;
    for (char *p = strtok_r(s, " \t\n", &save); p && n < cap; p = strtok_r(NULL, " \t\n", &save))
        out[n++] = p;
    return n;
}
static const char *status_value(char *buf, const char *key) {
    char *s = strstr(buf, key);
    if (!s) return "NA";
    s += strlen(key);
    s += strspn(s, " \t");
    size_t len = strspn(s, "0123456789");
    if (!len) return "NA";
    s[len] = 0;
    return s;
}

enum { STAT, SCHEDSTAT, STATUS, WCHAN, SYSCALL, FIELD_COUNT };
static const char *names[] = {"stat", "schedstat", "status", "wchan", "syscall"};
static char data[FIELD_COUNT][8192];

static bool sample(FILE *out, const int *fds, int pid, long seq, long hz, uint64_t freq) {
    uint64_t start_ns = mono(), begin = ticks();
    for (int i = 0; i < FIELD_COUNT; ++i)
        if (read_field(fds[i], data[i], sizeof(data[i]))) data[i][0] = 0;
    uint64_t end = ticks(), end_ns = mono();
    char *tail = strrchr(data[STAT], ')'), *stat[64];
    if (!tail || words(tail + 1, stat, 64) < 37) return false;
    /* stat[0] is field 3 (state). stat[36] is field 39 (last CPU). */
    char *sched[3] = {"NA", "NA", "NA"};
    words(data[SCHEDSTAT], sched, 3);
    const char *vol = "NA", *invol = "NA";
    char *save = NULL;
    for (char *p = strtok_r(data[STATUS], "\n", &save); p; p = strtok_r(NULL, "\n", &save)) {
        if (!strncmp(p, "voluntary_ctxt_switches:", 24)) vol = status_value(p, ":");
        else if (!strncmp(p, "nonvoluntary_ctxt_switches:", 27)) invol = status_value(p, ":");
    }
    char *args[9];
    size_t n = words(data[SYSCALL], args, 9);
    const char *nr = n ? args[0] : "NA";
    /* Linux prints NR + six args + SP + PC, or -1 + SP + PC outside a syscall. */
    const char *pc = n == 9 || (n == 3 && !strcmp(nr, "-1")) ? args[n - 1] : "NA";
    uint64_t user = strtoull(stat[11], NULL, 10), sys = strtoull(stat[12], NULL, 10);
    uint64_t user_ns = user / hz * 1000000000 + user % hz * 1000000000 / hz;
    uint64_t sys_ns = sys / hz * 1000000000 + sys % hz * 1000000000 / hz;
    int wrote = fprintf(out, "%ld\t%d\t%s\t%"PRIu64"\t%"PRIu64"\t%"PRIu64"\t%"PRIu64
        "\t%"PRIu64"\t%ld\t%s\t%"PRIu64"\t%"PRIu64"\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n",
        seq, pid, stat[19], start_ns, begin, end, end_ns, freq, hz,
        stat[0], user_ns, sys_ns, sched[0], sched[1], sched[2], vol, invol, stat[7], stat[9],
        stat[36], *data[WCHAN] ? data[WCHAN] : "NA", nr, pc);
    if (wrote < 0) fail("write output");
    return true;
}

static void wait_until(uint64_t deadline) {
    while (!stopped) {
        uint64_t now = mono();
        if (now >= deadline) break;
        uint64_t left = deadline - now;
        struct timespec delay = {(time_t)(left / 1000000000), (long)(left % 1000000000)};
        if (nanosleep(&delay, NULL) && errno != EINTR) fail("nanosleep");
    }
}

int main(int argc, char **argv) {
    if (argc < 2 || argc > 5) {
        fputs("Usage: main-sampler OUTPUT.tsv [COMM=Preferences] [INTERVAL_MS=15] [SAMPLES=400]\n", stderr);
        return 2;
    }
    const char *comm = argc > 2 ? argv[2] : "Preferences";
    long ms = argc > 3 ? positive(argv[3], 60000) : 15;
    long count = argc > 4 ? positive(argv[4], INT_MAX) : 400;
    struct sigaction action = {0};
    action.sa_handler = stop;
    sigemptyset(&action.sa_mask);
    if (sigaction(SIGTERM, &action, NULL) || sigaction(SIGINT, &action, NULL)) fail("sigaction");
    int pid = 0, task = -1;
    while (!stopped && (task = discover(comm, &pid)) < 0) wait_until(mono() + 200000000);
    if (task < 0) return 1;
    int fds[FIELD_COUNT];
    for (int i = 0; i < FIELD_COUNT; ++i) {
        fds[i] = openat(task, names[i], O_RDONLY);
        if (i == STAT && fds[i] < 0) fail("open stat");
    }
    long hz = sysconf(_SC_CLK_TCK);
    if (hz <= 0) fail("USER_HZ");
    uint64_t freq;
    __asm__ volatile ("mrs %0, cntfrq_el0" : "=r"(freq));
    int fd = open(argv[1], O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (fd < 0) fail(argv[1]);
    FILE *out = fdopen(fd, "w");
    if (!out) fail("fdopen");
    fputs("seq\tpid\tstarttime_ticks\tmono_begin_ns\tcntvct_begin\tcntvct_end\tmono_end_ns\tcntfrq_hz\tuser_hz\tstate\tutime_ns\tstime_ns\truntime_ns\trunqueue_ns\tslices\tvol_switches\tinvol_switches\tminflt\tmajflt\tcpu\twchan\tsyscall\tpc\n", out);
    uint64_t due = mono(), step = (uint64_t)ms * 1000000;
    int result = 0;
    for (long i = 0; !stopped && i < count; ++i) {
        wait_until(due);
        if (stopped) break;
        if (!sample(out, fds, pid, i, hz, freq)) {
            fputs("Lost task or could not read its stat\n", stderr); result = 1; break;
        }
        if (i % 8 == 0 && fflush(out)) fail("flush output");
        due += step;
        uint64_t now = mono();
        if (due < now) due += ((now - due) / step + 1) * step;
    }
    if (fclose(out)) fail("close output");
    return result;
}
