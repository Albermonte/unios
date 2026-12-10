#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include <asm/hwcap.h>
#include <errno.h>
#include <inttypes.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/auxv.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

enum { samples = 16, case_timeout_seconds = 10 };
static const unsigned long address_keys =
    PR_PAC_APIAKEY | PR_PAC_APIBKEY | PR_PAC_APDAKEY | PR_PAC_APDBKEY;

extern uint64_t probe_blraa(uint64_t input, uint64_t modifier, unsigned *changed);
extern unsigned probe_retab(unsigned stack_slots);
extern uint64_t probe_ldraa_offset(const uint64_t *base, uintptr_t *after, unsigned *changed);
extern uint64_t probe_ldraa_preindex(const uint64_t *base, uintptr_t *after, unsigned *changed);

struct test_case {
    const char *name;
    bool disabled;
    bool (*run)(const struct test_case *test);
};

static bool check(const struct test_case *test, const char *name,
                  int64_t actual, int64_t expected, int error)
{
    bool ok = actual == expected && error == 0;
    printf("{\"type\":\"check\",\"case\":\"%s\",\"check\":\"%s\",\"actual\":%" PRId64
           ",\"expected\":%" PRId64 ",\"errno\":%d,\"ok\":%s}\n",
           test->name, name, actual, expected, error, ok ? "true" : "false");
    return ok;
}

static bool read_keys(const struct test_case *test, const char *name, unsigned long expected)
{
    int result = prctl(PR_PAC_GET_ENABLED_KEYS, 0UL, 0UL, 0UL, 0UL);
    return check(test, name, result, (int64_t)expected, result < 0 ? errno : 0);
}

static bool set_keys(const struct test_case *test, const char *name,
                     unsigned long affected, unsigned long enabled)
{
    int result = prctl(PR_PAC_SET_ENABLED_KEYS, affected, enabled, 0UL, 0UL);
    return check(test, name, result, 0, result < 0 ? errno : 0);
}

static bool check_prctl(const struct test_case *test)
{
    bool ok = read_keys(test, "initial", address_keys);
    ok &= set_keys(test, "disable_ia", PR_PAC_APIAKEY, 0UL);
    ok &= read_keys(test, "read_partial", address_keys & ~PR_PAC_APIAKEY);
    ok &= set_keys(test, "disable_all", address_keys, 0UL);
    ok &= read_keys(test, "read_disabled", 0UL);
    ok &= set_keys(test, "restore_all", address_keys, address_keys);
    ok &= read_keys(test, "read_restored", address_keys);
    return ok;
}

struct thread_fixture {
    const struct test_case *test;
    pthread_barrier_t barrier;
    bool ok;
};

static void *change_worker_keys(void *argument)
{
    struct thread_fixture *fixture = argument;
    const struct test_case *test = fixture->test;
    bool ok = read_keys(test, "worker_initial", address_keys);
    ok &= set_keys(test, "worker_disable_all", address_keys, 0UL);
    ok &= read_keys(test, "worker_disabled", 0UL);

    // Keep the worker alive with its keys disabled during the main thread's read.
    pthread_barrier_wait(&fixture->barrier);
    pthread_barrier_wait(&fixture->barrier);

    ok &= read_keys(test, "worker_still_disabled", 0UL);
    fixture->ok = ok;
    return NULL;
}

static bool check_thread(const struct test_case *test)
{
    struct thread_fixture fixture = { .test = test };
    pthread_t worker;
    bool ok = read_keys(test, "main_initial", address_keys);
    int error = pthread_barrier_init(&fixture.barrier, NULL, 2);
    if (!check(test, "barrier_init", error, 0, error))
        return false;
    error = pthread_create(&worker, NULL, change_worker_keys, &fixture);
    if (!check(test, "worker_create", error, 0, error)) {
        pthread_barrier_destroy(&fixture.barrier);
        return false;
    }

    pthread_barrier_wait(&fixture.barrier);
    ok &= read_keys(test, "main_while_worker_disabled", address_keys);
    pthread_barrier_wait(&fixture.barrier);
    error = pthread_join(worker, NULL);
    if (!check(test, "worker_join", error, 0, error))
        return false;
    error = pthread_barrier_destroy(&fixture.barrier);
    ok &= check(test, "barrier_destroy", error, 0, error);
    return ok && fixture.ok;
}

static bool check_signatures(const struct test_case *test, unsigned changes)
{
    return check(test, "signature_changes_observed", changes != 0, !test->disabled, 0);
}

static bool check_blraa(const struct test_case *test)
{
    unsigned changes = 0;
    unsigned matches = 0;
    for (unsigned index = 0; index < samples; index++) {
        uint64_t input = UINT64_C(0x7799213a896f4523) + index;
        unsigned changed = 0;
        uint64_t result = probe_blraa(input, UINT64_C(0x5a39) + index, &changed);
        matches += result == input + UINT64_C(0x5a5);
        changes += changed;
    }
    bool ok = check(test, "callee_result_matches", matches, samples, 0);
    return check_signatures(test, changes) && ok;
}

static bool check_retab(const struct test_case *test)
{
    unsigned changes = 0;
    unsigned matches = 0;
    for (unsigned index = 0; index < samples; index++) {
        unsigned result = probe_retab(index);
        matches += (result >> 1) == 0x7d57;
        changes += result & 1;
    }
    bool ok = check(test, "returned_sample_count", matches, samples, 0);
    return check_signatures(test, changes) && ok;
}

static bool check_ldraa(const struct test_case *test, bool writeback)
{
    unsigned changes = 0;
    unsigned value_matches = 0;
    unsigned base_matches = 0;
    uint64_t fixture[samples + 1];
    for (unsigned index = 0; index <= samples; index++)
        fixture[index] = UINT64_C(0x698f139b75a1d3e2) + index;

    for (unsigned index = 0; index < samples; index++) {
        unsigned changed = 0;
        uintptr_t after = 0;
        const uint64_t *base = &fixture[index];
        uint64_t result = writeback
            ? probe_ldraa_preindex(base, &after, &changed)
            : probe_ldraa_offset(base, &after, &changed);
        value_matches += result == base[1];
        base_matches += after == (writeback ? (uintptr_t)(base + 1) : 1);
        changes += changed;
    }
    bool ok = check(test, "indexed_value_matches", value_matches, samples, 0);
    ok &= check(test, writeback ? "writeback_address_matches" : "signed_base_preserved",
                base_matches, samples, 0);
    return check_signatures(test, changes) && ok;
}

static bool check_ldraa_offset(const struct test_case *test)
{
    return check_ldraa(test, false);
}

static bool check_ldraa_preindex(const struct test_case *test)
{
    return check_ldraa(test, true);
}

static const struct test_case tests[] = {
    { "prctl.address_keys", false, check_prctl },
    { "prctl.thread_local", false, check_thread },
    { "blraa.enabled", false, check_blraa },
    { "blraa.disabled", true, check_blraa },
    { "retab.enabled", false, check_retab },
    { "retab.disabled", true, check_retab },
    { "ldraa.offset.enabled", false, check_ldraa_offset },
    { "ldraa.offset.disabled", true, check_ldraa_offset },
    { "ldraa.preindex.enabled", false, check_ldraa_preindex },
    { "ldraa.preindex.disabled", true, check_ldraa_preindex },
};

static const char *signal_name(int number)
{
    switch (number) {
    case SIGILL: return "SIGILL";
    case SIGSEGV: return "SIGSEGV";
    case SIGBUS: return "SIGBUS";
    case SIGTRAP: return "SIGTRAP";
    case SIGABRT: return "SIGABRT";
    case SIGALRM: return "SIGALRM";
    default: return "OTHER";
    }
}

static bool run_case(const struct test_case *test)
{
    printf("{\"type\":\"start\",\"case\":\"%s\"}\n", test->name);
    pid_t pid = fork();
    if (pid == 0) {
        struct rlimit no_core = { 0, 0 };
        setrlimit(RLIMIT_CORE, &no_core);
        alarm(case_timeout_seconds);
        if (test->disabled) {
            bool ok = set_keys(test, "disable_all", address_keys, 0UL);
            ok &= read_keys(test, "read_disabled", 0UL);
            if (!ok)
                _exit(2);
        }
        _exit(test->run(test) ? 0 : 1);
    }
    if (pid < 0) {
        printf("{\"type\":\"result\",\"case\":\"%s\",\"status\":\"error\","
               "\"operation\":\"fork\",\"errno\":%d}\n", test->name, errno);
        return false;
    }

    int status;
    pid_t result;
    do {
        result = waitpid(pid, &status, 0);
    } while (result < 0 && errno == EINTR);
    if (result < 0) {
        printf("{\"type\":\"result\",\"case\":\"%s\",\"status\":\"error\","
               "\"operation\":\"waitpid\",\"errno\":%d}\n", test->name, errno);
        return false;
    }
    if (WIFSIGNALED(status)) {
        int number = WTERMSIG(status);
        printf("{\"type\":\"result\",\"case\":\"%s\",\"status\":\"signal\","
               "\"signal\":%d,\"signal_name\":\"%s\"}\n", test->name, number, signal_name(number));
        return false;
    }
    if (!WIFEXITED(status)) {
        printf("{\"type\":\"result\",\"case\":\"%s\",\"status\":\"error\","
               "\"operation\":\"child_status\",\"wait_status\":%d}\n", test->name, status);
        return false;
    }

    int exit_code = WEXITSTATUS(status);
    const char *outcome = "fail";
    if (exit_code == 0)
        outcome = "pass";
    if (exit_code == 2)
        outcome = "blocked";
    printf("{\"type\":\"result\",\"case\":\"%s\",\"status\":\"%s\",\"exit\":%d}\n",
           test->name, outcome, exit_code);
    return exit_code == 0;
}

int main(int argc, char **argv)
{
    size_t count = sizeof(tests) / sizeof(tests[0]);
    if (argc == 2 && strcmp(argv[1], "--list") == 0) {
        for (size_t index = 0; index < count; index++)
            puts(tests[index].name);
        return 0;
    }
    const char *selection = NULL;
    if (argc == 3 && strcmp(argv[1], "--case") == 0) {
        for (size_t index = 0; index < count; index++) {
            if (strcmp(argv[2], tests[index].name) == 0)
                selection = tests[index].name;
        }
        if (selection == NULL) {
            fprintf(stderr, "Unknown case: %s\n", argv[2]);
            return 2;
        }
    } else if (argc != 1) {
        fprintf(stderr, "Usage: %s [--list | --case NAME]\n", argv[0]);
        return argc == 2 && strcmp(argv[1], "--help") == 0 ? 0 : 2;
    }

    if (setvbuf(stdout, NULL, _IOLBF, 0) != 0)
        return 2;
    unsigned long hwcap = getauxval(AT_HWCAP);
    printf("{\"type\":\"suite\",\"schema\":1,\"hwcap_paca\":%s,\"hwcap_pacg\":%s}\n",
           hwcap & HWCAP_PACA ? "true" : "false", hwcap & HWCAP_PACG ? "true" : "false");
    unsigned passed = 0;
    unsigned total = 0;
    for (size_t index = 0; index < count; index++) {
        if (selection == NULL || selection == tests[index].name) {
            passed += run_case(&tests[index]);
            total++;
        }
    }
    printf("{\"type\":\"summary\",\"total\":%u,\"passed\":%u,\"failed\":%u}\n",
           total, passed, total - passed);
    if (fflush(stdout) != 0 || ferror(stdout))
        return 2;
    return passed == total ? 0 : 1;
}
