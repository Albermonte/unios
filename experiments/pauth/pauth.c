#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include <asm/hwcap.h>
#include <errno.h>
#include <inttypes.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/auxv.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

enum {
    samples = 16,
    key_count = 4,
    case_timeout_seconds = 20,
    op_timeout_seconds = 5,
    trap_exit = 0x55,
    target_result = 0x5a5a,
    retab_result = 0x7d57,
};

static const unsigned long address_keys =
    PR_PAC_APIAKEY | PR_PAC_APIBKEY | PR_PAC_APDAKEY | PR_PAC_APDBKEY;
static const char *const key_names[key_count] = { "ia", "ib", "da", "db" };

extern uint64_t pa_target(void);
extern uint64_t pa_pacia(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_pacib(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_pacda(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_pacdb(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_pacdza(uint64_t pointer);
extern uint64_t pa_pacdzb(uint64_t pointer);
extern uint64_t pa_autia(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_autdb(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_ldraa(uint64_t pointer);
extern uint64_t pa_blraa(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_blrab(uint64_t pointer, uint64_t modifier);
extern uint64_t pa_retab(uint64_t stack_slots, uint64_t mode);
extern uint64_t pa_read_isar1(void);
extern uint64_t pa_read_isar2(void);
extern const char pa_autia_insn[], pa_autdb_insn[], pa_ldraa_insn[];
extern const char pa_blraa_insn[], pa_blrab_insn[], pa_retab_insn[];

enum retab_mode { retab_checked_wrong_sp, retab_forced_wrong_sp, retab_matching_sp };

typedef uint64_t (*sign_function)(uint64_t pointer, uint64_t modifier);
static const sign_function signers[key_count] = { pa_pacia, pa_pacib, pa_pacda, pa_pacdb };

static uint64_t data_words[samples];

struct shared_state {
    volatile int phase;
    volatile int signal_number;
    volatile int signal_code;
    volatile int trap_phase;
    volatile uint64_t signal_address;
    volatile uint64_t value;
    volatile uint64_t auxiliary;
};

static struct shared_state *shared;
static const char *self_path;
static int pauth_level = -1;

struct test_case {
    const char *name;
    bool (*run)(const struct test_case *test);
};

static uint64_t target_address(void)
{
    return (uint64_t)(uintptr_t)pa_target;
}

static uint64_t data_address(unsigned index)
{
    return (uint64_t)(uintptr_t)&data_words[index];
}

static uint64_t modifier(unsigned index)
{
    return UINT64_C(0x5a39) + index;
}

static uint64_t sample_pointer(unsigned key, unsigned index)
{
    return key < 2 ? target_address() : data_address(index);
}

static bool check(const struct test_case *test, const char *name,
                  int64_t actual, int64_t expected, int error)
{
    bool ok = actual == expected && error == 0;
    printf("{\"type\":\"check\",\"case\":\"%s\",\"check\":\"%s\",\"actual\":%" PRId64
           ",\"expected\":%" PRId64 ",\"errno\":%d,\"ok\":%s}\n",
           test->name, name, actual, expected, error, ok ? "true" : "false");
    return ok;
}

static bool check_true(const struct test_case *test, const char *name, bool value)
{
    return check(test, name, value, 1, 0);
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

static void sign_all(uint64_t signatures[key_count][samples])
{
    for (unsigned key = 0; key < key_count; key++) {
        for (unsigned index = 0; index < samples; index++)
            signatures[key][index] = signers[key](sample_pointer(key, index), modifier(index));
    }
}

static unsigned count_equal(const uint64_t left[samples], const uint64_t right[samples])
{
    unsigned equal = 0;
    for (unsigned index = 0; index < samples; index++)
        equal += left[index] == right[index];
    return equal;
}

static unsigned count_unchanged(unsigned key, const uint64_t signatures[samples])
{
    unsigned unchanged = 0;
    for (unsigned index = 0; index < samples; index++)
        unchanged += signatures[index] == sample_pointer(key, index);
    return unchanged;
}

static int first_difference(const uint64_t left[samples], const uint64_t right[samples])
{
    for (unsigned index = 0; index < samples; index++) {
        if (left[index] != right[index])
            return (int)index;
    }
    return -1;
}

static void on_trap(int number, siginfo_t *info, void *context)
{
    (void)context;
    shared->signal_number = number;
    shared->signal_code = info->si_code;
    shared->signal_address = (uint64_t)(uintptr_t)info->si_addr;
    shared->trap_phase = shared->phase;
    _exit(trap_exit);
}

static void install_trap_handlers(void)
{
    struct sigaction action;
    memset(&action, 0, sizeof(action));
    action.sa_sigaction = on_trap;
    action.sa_flags = SA_SIGINFO;
    sigemptyset(&action.sa_mask);
    sigaction(SIGILL, &action, NULL);
    sigaction(SIGSEGV, &action, NULL);
    sigaction(SIGBUS, &action, NULL);
}

enum outcome_kind { outcome_returned, outcome_trapped, outcome_other };

struct outcome {
    enum outcome_kind kind;
    int wait_status;
    int signal_number;
    int signal_code;
    int trap_phase;
    uint64_t signal_address;
    uint64_t value;
    uint64_t auxiliary;
};

struct operation {
    uint64_t (*call)(const struct operation *operation);
    uint64_t pointer;
    uint64_t modifier;
};

static uint64_t enter(void)
{
    shared->phase = 1;
    __asm__ volatile("" ::: "memory");
    return 0;
}

static uint64_t leave(uint64_t value)
{
    __asm__ volatile("" ::: "memory");
    shared->phase = 2;
    return value;
}

static uint64_t call_blraa(const struct operation *op)
{
    enter();
    return leave(pa_blraa(op->pointer, op->modifier));
}

static uint64_t call_blrab(const struct operation *op)
{
    enter();
    return leave(pa_blrab(op->pointer, op->modifier));
}

static uint64_t call_autia(const struct operation *op)
{
    enter();
    return leave(pa_autia(op->pointer, op->modifier));
}

static uint64_t call_autdb(const struct operation *op)
{
    enter();
    return leave(pa_autdb(op->pointer, op->modifier));
}

static uint64_t call_ldraa(const struct operation *op)
{
    enter();
    return leave(pa_ldraa(op->pointer));
}

static uint64_t call_retab(const struct operation *op)
{
    enter();
    return leave(pa_retab(op->pointer, op->modifier));
}

static void run_isolated(const struct operation *op, struct outcome *result)
{
    memset((void *)shared, 0, sizeof(*shared));
    memset(result, 0, sizeof(*result));
    fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
        struct rlimit no_core = { 0, 0 };
        setrlimit(RLIMIT_CORE, &no_core);
        alarm(op_timeout_seconds);
        install_trap_handlers();
        shared->value = op->call(op);
        _exit(0);
    }
    result->kind = outcome_other;
    if (pid < 0)
        return;
    int status = 0;
    pid_t waited;
    do {
        waited = waitpid(pid, &status, 0);
    } while (waited < 0 && errno == EINTR);
    result->wait_status = status;
    result->signal_number = shared->signal_number;
    result->signal_code = shared->signal_code;
    result->trap_phase = shared->trap_phase;
    result->signal_address = shared->signal_address;
    result->value = shared->value;
    result->auxiliary = shared->auxiliary;
    if (waited == pid && WIFEXITED(status) && WEXITSTATUS(status) == 0)
        result->kind = outcome_returned;
    if (waited == pid && WIFEXITED(status) && WEXITSTATUS(status) == trap_exit)
        result->kind = outcome_trapped;
}

static void observe(const struct test_case *test, const char *name, const struct outcome *result,
                    const char *instruction)
{
    static const char *const kinds[] = { "returned", "trapped", "other" };
    printf("{\"type\":\"observe\",\"case\":\"%s\",\"op\":\"%s\",\"outcome\":\"%s\","
           "\"wait_status\":%d,\"signal\":%d,\"si_code\":%d,\"phase\":%d,"
           "\"si_addr_is_instruction\":%s}\n",
           test->name, name, kinds[result->kind], result->wait_status, result->signal_number,
           result->signal_code, result->trap_phase,
           instruction != NULL && result->signal_address == (uint64_t)(uintptr_t)instruction
               ? "true" : "false");
}

static bool is_fpac_trap(const struct outcome *result, const char *instruction)
{
    return result->kind == outcome_trapped && result->signal_number == SIGILL &&
           result->signal_code == ILL_ILLOPN && result->trap_phase == 1 &&
           result->signal_address == (uint64_t)(uintptr_t)instruction;
}

static bool is_use_fault(const struct outcome *result)
{
    return result->kind == outcome_trapped && result->signal_number == SIGSEGV &&
           result->trap_phase == 1;
}

// Combined instructions trap at the instruction only with FEAT_FPACCOMBINE (level 5).
static bool expect_combined_failure(const struct test_case *test, const char *name,
                                    const struct operation *op, const char *instruction)
{
    struct outcome result;
    run_isolated(op, &result);
    observe(test, name, &result, instruction);
    bool ok;
    if (pauth_level >= 5)
        ok = is_fpac_trap(&result, instruction);
    else if (pauth_level >= 1)
        ok = is_use_fault(&result);
    else
        ok = is_fpac_trap(&result, instruction) || is_use_fault(&result);
    return check_true(test, name, ok);
}

// Standalone AUT traps with FEAT_FPAC (level 4+); earlier levels return a corrupted pointer.
static bool expect_standalone_failure(const struct test_case *test, const char *name,
                                      const struct operation *op, const char *instruction,
                                      uint64_t original)
{
    struct outcome result;
    run_isolated(op, &result);
    observe(test, name, &result, instruction);
    bool corrupted = result.kind == outcome_returned && result.value != original;
    bool ok;
    if (pauth_level >= 4)
        ok = is_fpac_trap(&result, instruction);
    else if (pauth_level >= 1)
        ok = corrupted;
    else
        ok = is_fpac_trap(&result, instruction) || corrupted;
    return check_true(test, name, ok);
}

static bool expect_return(const struct test_case *test, const char *name,
                          const struct operation *op, uint64_t expected)
{
    struct outcome result;
    run_isolated(op, &result);
    observe(test, name, &result, NULL);
    return check_true(test, name, result.kind == outcome_returned && result.value == expected);
}

static int find_differing(sign_function left, sign_function right, bool instruction,
                          bool swap_modifier, uint64_t *pointer, uint64_t *mod)
{
    for (unsigned index = 0; index < samples; index++) {
        uint64_t candidate = instruction ? target_address() : data_address(index);
        uint64_t a = left(candidate, modifier(index));
        uint64_t b = right(candidate, swap_modifier ? modifier(index) ^ 0x8000 : modifier(index));
        if (a != b) {
            *pointer = candidate;
            *mod = modifier(index);
            return (int)index;
        }
    }
    return -1;
}

static uint64_t wrong_modifier(uint64_t mod)
{
    return mod ^ 0x8000;
}

static bool check_blraa_modifier(const struct test_case *test)
{
    uint64_t pointer, mod;
    bool found = find_differing(pa_pacia, pa_pacia, true, true, &pointer, &mod) >= 0;
    if (!check_true(test, "differing_signature_found", found))
        return false;
    uint64_t signed_pointer = pa_pacia(pointer, mod);
    struct operation good = { call_blraa, signed_pointer, mod };
    struct operation bad = { call_blraa, signed_pointer, wrong_modifier(mod) };
    bool ok = expect_return(test, "control_matching_modifier", &good, target_result);
    return expect_combined_failure(test, "wrong_modifier_fails", &bad, pa_blraa_insn) && ok;
}

static bool check_blrab_key(const struct test_case *test)
{
    uint64_t pointer, mod;
    bool found = find_differing(pa_pacia, pa_pacib, true, false, &pointer, &mod) >= 0;
    if (!check_true(test, "differing_signature_found", found))
        return false;
    struct operation good = { call_blrab, pa_pacib(pointer, mod), mod };
    struct operation bad = { call_blrab, pa_pacia(pointer, mod), mod };
    bool ok = expect_return(test, "control_matching_key", &good, target_result);
    return expect_combined_failure(test, "ia_signed_ib_auth_fails", &bad, pa_blrab_insn) && ok;
}

static bool check_autia_modifier(const struct test_case *test)
{
    uint64_t pointer, mod;
    bool found = find_differing(pa_pacia, pa_pacia, true, true, &pointer, &mod) >= 0;
    if (!check_true(test, "differing_signature_found", found))
        return false;
    uint64_t signed_pointer = pa_pacia(pointer, mod);
    struct operation good = { call_autia, signed_pointer, mod };
    struct operation bad = { call_autia, signed_pointer, wrong_modifier(mod) };
    bool ok = expect_return(test, "control_matching_modifier", &good, pointer);
    return expect_standalone_failure(test, "wrong_modifier_fails", &bad, pa_autia_insn, pointer) &&
           ok;
}

static bool check_autdb_key(const struct test_case *test)
{
    uint64_t pointer, mod;
    bool found = find_differing(pa_pacda, pa_pacdb, false, false, &pointer, &mod) >= 0;
    if (!check_true(test, "differing_signature_found", found))
        return false;
    struct operation good = { call_autdb, pa_pacdb(pointer, mod), mod };
    struct operation bad = { call_autdb, pa_pacda(pointer, mod), mod };
    bool ok = expect_return(test, "control_matching_key", &good, pointer);
    return expect_standalone_failure(test, "da_signed_db_auth_fails", &bad, pa_autdb_insn,
                                     pointer) && ok;
}

static uint64_t zero_modifier_da(uint64_t pointer, uint64_t mod)
{
    (void)mod;
    return pa_pacdza(pointer);
}

static uint64_t zero_modifier_db(uint64_t pointer, uint64_t mod)
{
    (void)mod;
    return pa_pacdzb(pointer);
}

static bool check_ldraa_key(const struct test_case *test)
{
    uint64_t pointer, mod;
    int index = find_differing(zero_modifier_da, zero_modifier_db, false, false, &pointer, &mod);
    if (!check_true(test, "differing_signature_found", index >= 0))
        return false;
    struct operation good = { call_ldraa, pa_pacdza(pointer), 0 };
    struct operation bad = { call_ldraa, pa_pacdzb(pointer), 0 };
    bool ok = expect_return(test, "control_matching_key", &good, data_words[index]);
    return expect_combined_failure(test, "db_signed_ldraa_fails", &bad, pa_ldraa_insn) && ok;
}

static bool check_retab_modifier(const struct test_case *test)
{
    struct operation good = { call_retab, 0, retab_matching_sp };
    bool ok = expect_return(test, "control_matching_sp", &good, retab_result);
    for (unsigned slots = 0; slots < samples; slots++) {
        struct outcome probe;
        struct operation collision = { call_retab, slots, retab_checked_wrong_sp };
        run_isolated(&collision, &probe);
        if (probe.kind == outcome_returned && probe.value == 0)
            continue;
        observe(test, "wrong_sp_fails", &probe, pa_retab_insn);
        bool failed = pauth_level >= 5 ? is_fpac_trap(&probe, pa_retab_insn)
                    : pauth_level >= 1 ? is_use_fault(&probe)
                    : is_fpac_trap(&probe, pa_retab_insn) || is_use_fault(&probe);
        return check_true(test, "wrong_sp_fails", failed) && ok;
    }
    return check_true(test, "differing_signature_found", false) && ok;
}

static bool wrong_auth_returns(const struct test_case *test)
{
    uint64_t target = target_address();
    uint64_t data = data_address(3);
    struct operation blraa = { call_blraa, pa_pacia(target, 7), wrong_modifier(7) };
    struct operation blrab = { call_blrab, pa_pacia(target, 7), 7 };
    struct operation autia = { call_autia, pa_pacia(target, 7), wrong_modifier(7) };
    struct operation autdb = { call_autdb, pa_pacda(data, 7), 7 };
    struct operation ldraa = { call_ldraa, pa_pacdzb(data), 0 };
    struct operation retab = { call_retab, 1, retab_forced_wrong_sp };
    bool ok = expect_return(test, "blraa_wrong_modifier_returns", &blraa, target_result);
    ok &= expect_return(test, "blrab_wrong_key_returns", &blrab, target_result);
    ok &= expect_return(test, "autia_wrong_modifier_returns", &autia, target);
    ok &= expect_return(test, "autdb_wrong_key_returns", &autdb, data);
    ok &= expect_return(test, "ldraa_wrong_key_returns", &ldraa, data_words[3]);
    ok &= expect_return(test, "retab_wrong_sp_returns", &retab, retab_result);
    return ok;
}

static bool check_disabled_wrong(const struct test_case *test)
{
    bool ok = set_keys(test, "disable_all", address_keys, 0UL);
    ok &= read_keys(test, "read_disabled", 0UL);
    if (!ok)
        _exit(2);
    return wrong_auth_returns(test);
}

static bool check_disabled_partial(const struct test_case *test)
{
    uint64_t pointer, mod;
    bool found = find_differing(pa_pacib, pa_pacib, true, true, &pointer, &mod) >= 0;
    if (!check_true(test, "differing_signature_found", found))
        return false;
    uint64_t ib_signed = pa_pacib(pointer, mod);
    bool ok = set_keys(test, "disable_ia", PR_PAC_APIAKEY, 0UL);
    ok &= read_keys(test, "read_partial", address_keys & ~PR_PAC_APIAKEY);
    if (!ok)
        _exit(2);
    uint64_t ia_signed = pa_pacia(pointer, mod);
    ok &= check(test, "ia_sign_is_identity", ia_signed == pointer, 1, 0);
    struct operation ia = { call_blraa, ia_signed, wrong_modifier(mod) };
    struct operation ib = { call_blrab, ib_signed, wrong_modifier(mod) };
    ok &= expect_return(test, "ia_wrong_modifier_returns", &ia, target_result);
    return expect_combined_failure(test, "ib_wrong_modifier_fails", &ib, pa_blrab_insn) && ok;
}

static bool wait_child(const struct test_case *test, const char *name, pid_t pid)
{
    if (!check(test, "fork", pid < 0 ? -1 : 0, 0, pid < 0 ? errno : 0))
        return false;
    int status = 0;
    pid_t waited;
    do {
        waited = waitpid(pid, &status, 0);
    } while (waited < 0 && errno == EINTR);
    return check(test, name, waited == pid ? status : -1, 0, waited < 0 ? errno : 0);
}

static bool check_fork_keys(const struct test_case *test)
{
    uint64_t parent[key_count][samples];
    sign_all(parent);
    fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
        uint64_t child[key_count][samples];
        sign_all(child);
        bool ok = true;
        char name[48];
        for (unsigned key = 0; key < key_count; key++) {
            snprintf(name, sizeof(name), "child_%s_signatures_equal", key_names[key]);
            ok &= check(test, name, count_equal(parent[key], child[key]), samples, 0);
        }
        uint64_t result = pa_blraa(parent[0][0], modifier(0));
        ok &= check(test, "child_auths_parent_pointer", result == target_result, 1, 0);
        fflush(stdout);
        _exit(ok ? 0 : 1);
    }
    return wait_child(test, "child_status", pid);
}

static bool check_fork_mask(const struct test_case *test)
{
    unsigned long enabled = PR_PAC_APIBKEY | PR_PAC_APDBKEY;
    bool ok = set_keys(test, "disable_ia_da", address_keys, enabled);
    ok &= read_keys(test, "parent_mask", enabled);
    if (!ok)
        _exit(2);
    fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
        bool child_ok = read_keys(test, "child_mask", enabled);
        uint64_t child[key_count][samples];
        sign_all(child);
        child_ok &= check(test, "child_ia_unchanged", count_unchanged(0, child[0]), samples, 0);
        child_ok &= check(test, "child_da_unchanged", count_unchanged(2, child[2]), samples, 0);
        child_ok &= check(test, "child_ib_changes", count_unchanged(1, child[1]) < samples, 1, 0);
        child_ok &= check(test, "child_db_changes", count_unchanged(3, child[3]) < samples, 1, 0);
        fflush(stdout);
        _exit(child_ok ? 0 : 1);
    }
    return wait_child(test, "child_status", pid);
}

static bool exec_self(const struct test_case *test, uint64_t signatures[key_count][samples])
{
    char *arguments[3 + key_count * samples + 1];
    char values[key_count * samples][20];
    arguments[0] = (char *)self_path;
    arguments[1] = "--exec-child";
    arguments[2] = (char *)test->name;
    for (unsigned slot = 0; slot < key_count * samples; slot++) {
        snprintf(values[slot], sizeof(values[slot]), "%016" PRIx64,
                 signatures[slot / samples][slot % samples]);
        arguments[3 + slot] = values[slot];
    }
    arguments[3 + key_count * samples] = NULL;
    fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
        execv("/proc/self/exe", arguments);
        execv(self_path, arguments);
        printf("{\"type\":\"check\",\"case\":\"%s\",\"check\":\"execv\",\"actual\":-1,"
               "\"expected\":0,\"errno\":%d,\"ok\":false}\n", test->name, errno);
        fflush(stdout);
        _exit(1);
    }
    return wait_child(test, "exec_child_status", pid);
}

static bool check_exec_rekey(const struct test_case *test)
{
    uint64_t parent[key_count][samples];
    sign_all(parent);
    return exec_self(test, parent);
}

static bool exec_child_rekey(const struct test_case *test, uint64_t parent[key_count][samples])
{
    bool ok = read_keys(test, "exec_mask", address_keys);
    uint64_t child[key_count][samples];
    sign_all(child);
    char name[48];
    for (unsigned key = 0; key < key_count; key++) {
        snprintf(name, sizeof(name), "exec_%s_signatures_change", key_names[key]);
        ok &= check(test, name, count_equal(parent[key], child[key]) < samples, 1, 0);
    }
    int index = first_difference(parent[0], child[0]);
    if (!check_true(test, "differing_signature_found", index >= 0))
        return false;
    struct operation fresh = { call_blraa, child[0][index], modifier((unsigned)index) };
    struct operation stale = { call_blraa, parent[0][index], modifier((unsigned)index) };
    ok &= expect_return(test, "exec_pointer_auths", &fresh, target_result);
    return expect_combined_failure(test, "pre_exec_pointer_fails", &stale, pa_blraa_insn) && ok;
}

static bool check_exec_mask(const struct test_case *test)
{
    bool ok = set_keys(test, "disable_all", address_keys, 0UL);
    ok &= read_keys(test, "read_disabled", 0UL);
    if (!ok)
        _exit(2);
    uint64_t parent[key_count][samples];
    sign_all(parent);
    char name[48];
    for (unsigned key = 0; key < key_count; key++) {
        snprintf(name, sizeof(name), "parent_%s_sign_is_identity", key_names[key]);
        ok &= check(test, name, count_unchanged(key, parent[key]), samples, 0);
    }
    return exec_self(test, parent) && ok;
}

static bool exec_child_mask(const struct test_case *test, uint64_t parent[key_count][samples])
{
    (void)parent;
    bool ok = read_keys(test, "exec_mask", address_keys);
    uint64_t child[key_count][samples];
    sign_all(child);
    char name[48];
    for (unsigned key = 0; key < key_count; key++) {
        snprintf(name, sizeof(name), "exec_%s_sign_changes", key_names[key]);
        ok &= check(test, name, count_unchanged(key, child[key]) < samples, 1, 0);
    }
    return ok;
}

static bool check_reset_ia(const struct test_case *test)
{
    uint64_t before[key_count][samples];
    uint64_t after[key_count][samples];
    sign_all(before);
    int result = prctl(PR_PAC_RESET_KEYS, PR_PAC_APIAKEY, 0UL, 0UL, 0UL);
    if (!check(test, "reset_ia", result, 0, result < 0 ? errno : 0))
        _exit(2);
    sign_all(after);
    bool ok = read_keys(test, "mask_unchanged", address_keys);
    ok &= check(test, "ia_signatures_change", count_equal(before[0], after[0]) < samples, 1, 0);
    ok &= check(test, "ib_signatures_equal", count_equal(before[1], after[1]), samples, 0);
    ok &= check(test, "da_signatures_equal", count_equal(before[2], after[2]), samples, 0);
    ok &= check(test, "db_signatures_equal", count_equal(before[3], after[3]), samples, 0);
    int index = first_difference(before[0], after[0]);
    if (!check_true(test, "differing_signature_found", index >= 0))
        return false;
    struct operation fresh = { call_blraa, after[0][index], modifier((unsigned)index) };
    struct operation stale = { call_blraa, before[0][index], modifier((unsigned)index) };
    ok &= expect_return(test, "new_key_pointer_auths", &fresh, target_result);
    return expect_combined_failure(test, "old_key_pointer_fails", &stale, pa_blraa_insn) && ok;
}

struct thread_fixture {
    const struct test_case *test;
    pthread_barrier_t barrier;
    uint64_t signatures[key_count][samples];
    int mask;
    uint64_t ia_sign;
    uint64_t pointer;
    uint64_t modifier;
};

static void *sign_in_worker(void *argument)
{
    struct thread_fixture *fixture = argument;
    sign_all(fixture->signatures);
    fixture->mask = prctl(PR_PAC_GET_ENABLED_KEYS, 0UL, 0UL, 0UL, 0UL);
    return NULL;
}

static bool join_worker(const struct test_case *test, struct thread_fixture *fixture)
{
    pthread_t worker;
    int error = pthread_create(&worker, NULL, sign_in_worker, fixture);
    if (!check(test, "worker_create", error, 0, error))
        return false;
    error = pthread_join(worker, NULL);
    return check(test, "worker_join", error, 0, error);
}

static bool check_thread_keys(const struct test_case *test)
{
    struct thread_fixture fixture = { .test = test };
    uint64_t main_signatures[key_count][samples];
    sign_all(main_signatures);
    if (!join_worker(test, &fixture))
        return false;
    bool ok = true;
    char name[48];
    for (unsigned key = 0; key < key_count; key++) {
        snprintf(name, sizeof(name), "worker_%s_signatures_equal", key_names[key]);
        ok &= check(test, name, count_equal(main_signatures[key], fixture.signatures[key]),
                    samples, 0);
    }
    return ok;
}

static bool check_thread_mask(const struct test_case *test)
{
    struct thread_fixture fixture = { .test = test };
    bool ok = set_keys(test, "disable_ia", PR_PAC_APIAKEY, 0UL);
    if (!ok)
        _exit(2);
    if (!join_worker(test, &fixture))
        return false;
    ok &= check(test, "worker_mask", fixture.mask, (int64_t)(address_keys & ~PR_PAC_APIAKEY), 0);
    ok &= check(test, "worker_ia_unchanged", count_unchanged(0, fixture.signatures[0]), samples, 0);
    ok &= check(test, "worker_ib_changes", count_unchanged(1, fixture.signatures[1]) < samples,
                1, 0);
    return ok;
}

static struct thread_fixture *local_fixture;

static void *disable_in_worker(void *argument)
{
    struct thread_fixture *fixture = argument;
    fixture->mask = prctl(PR_PAC_SET_ENABLED_KEYS, address_keys, 0UL, 0UL, 0UL);
    uint64_t unsigned_pointer = pa_pacia(fixture->pointer, fixture->modifier);
    shared->auxiliary = pa_blraa(unsigned_pointer, wrong_modifier(fixture->modifier));
    pthread_barrier_wait(&fixture->barrier);
    for (;;)
        pause();
    return NULL;
}

static uint64_t call_thread_local(const struct operation *op)
{
    (void)op;
    struct thread_fixture *fixture = local_fixture;
    pthread_t worker;
    if (pthread_barrier_init(&fixture->barrier, NULL, 2) != 0 ||
        pthread_create(&worker, NULL, disable_in_worker, fixture) != 0)
        _exit(3);
    pthread_barrier_wait(&fixture->barrier);
    if (fixture->mask != 0 || shared->auxiliary != target_result)
        _exit(4);
    enter();
    return leave(pa_blraa(fixture->ia_sign, wrong_modifier(fixture->modifier)));
}

static bool check_thread_local_auth(const struct test_case *test)
{
    struct thread_fixture fixture = { .test = test };
    uint64_t pointer, mod;
    bool found = find_differing(pa_pacia, pa_pacia, true, true, &pointer, &mod) >= 0;
    if (!check_true(test, "differing_signature_found", found))
        return false;
    fixture.pointer = pointer;
    fixture.modifier = mod;
    fixture.ia_sign = pa_pacia(pointer, mod);
    local_fixture = &fixture;
    struct operation op = { call_thread_local, 0, 0 };
    struct outcome result;
    run_isolated(&op, &result);
    observe(test, "main_wrong_modifier_fails_while_worker_disabled", &result, pa_blraa_insn);
    bool ok = check(test, "worker_wrong_modifier_returned", result.auxiliary, target_result, 0);
    bool failed = pauth_level >= 5 ? is_fpac_trap(&result, pa_blraa_insn)
                : pauth_level >= 1 ? is_use_fault(&result)
                : is_fpac_trap(&result, pa_blraa_insn) || is_use_fault(&result);
    return check_true(test, "main_wrong_modifier_fails_while_worker_disabled", failed) && ok;
}

static const struct test_case tests[] = {
    { "fail.blraa.modifier", check_blraa_modifier },
    { "fail.blrab.key", check_blrab_key },
    { "fail.autia.modifier", check_autia_modifier },
    { "fail.autdb.key", check_autdb_key },
    { "fail.ldraa.key", check_ldraa_key },
    { "fail.retab.modifier", check_retab_modifier },
    { "disabled.wrong_auth_returns", check_disabled_wrong },
    { "disabled.partial_ia", check_disabled_partial },
    { "fork.keys_inherited", check_fork_keys },
    { "fork.mask_inherited", check_fork_mask },
    { "exec.rekey", check_exec_rekey },
    { "exec.mask_reset", check_exec_mask },
    { "reset.ia_only", check_reset_ia },
    { "thread.keys_shared", check_thread_keys },
    { "thread.mask_inherited", check_thread_mask },
    { "thread.local_auth", check_thread_local_auth },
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
    fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
        struct rlimit no_core = { 0, 0 };
        setrlimit(RLIMIT_CORE, &no_core);
        alarm(case_timeout_seconds);
        bool ok = test->run(test);
        fflush(stdout);
        _exit(ok ? 0 : 1);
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
    int exit_code = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
    const char *outcome = exit_code == 0 ? "pass" : exit_code == 2 ? "blocked" : "fail";
    printf("{\"type\":\"result\",\"case\":\"%s\",\"status\":\"%s\",\"exit\":%d}\n",
           test->name, outcome, exit_code);
    return exit_code == 0;
}

static sigjmp_buf feature_probe;

static void on_feature_probe(int number)
{
    siglongjmp(feature_probe, number);
}

static uint64_t read_id_register(uint64_t (*reader)(void), bool *ok)
{
    struct sigaction action, previous;
    memset(&action, 0, sizeof(action));
    action.sa_handler = on_feature_probe;
    sigemptyset(&action.sa_mask);
    sigaction(SIGILL, &action, &previous);
    uint64_t value = 0;
    *ok = false;
    if (sigsetjmp(feature_probe, 1) == 0) {
        value = reader();
        *ok = true;
    }
    sigaction(SIGILL, &previous, NULL);
    return value;
}

// ID_AA64ISAR1_EL1 APA [7:4] and API [11:8], ID_AA64ISAR2_EL1 APA3 [15:12].
static int detect_pauth_level(uint64_t *isar1, uint64_t *isar2)
{
    if (!(getauxval(AT_HWCAP) & HWCAP_CPUID))
        return -1;
    bool ok;
    *isar1 = read_id_register(pa_read_isar1, &ok);
    if (!ok)
        return -1;
    int level = (int)((*isar1 >> 4) & 0xf);
    int api = (int)((*isar1 >> 8) & 0xf);
    level = api > level ? api : level;
    *isar2 = read_id_register(pa_read_isar2, &ok);
    int apa3 = ok ? (int)((*isar2 >> 12) & 0xf) : 0;
    level = apa3 > level ? apa3 : level;
    return level;
}

static int exec_child_main(int argc, char **argv)
{
    const struct test_case *test = NULL;
    for (size_t index = 0; index < sizeof(tests) / sizeof(tests[0]); index++) {
        if (strcmp(argv[2], tests[index].name) == 0)
            test = &tests[index];
    }
    if (test == NULL || argc != 3 + key_count * samples)
        return 2;
    uint64_t parent[key_count][samples];
    for (unsigned slot = 0; slot < key_count * samples; slot++)
        parent[slot / samples][slot % samples] = strtoull(argv[3 + slot], NULL, 16);
    bool ok = test->run == check_exec_rekey ? exec_child_rekey(test, parent)
                                            : exec_child_mask(test, parent);
    fflush(stdout);
    return ok ? 0 : 1;
}

int main(int argc, char **argv)
{
    size_t count = sizeof(tests) / sizeof(tests[0]);
    self_path = argv[0];
    for (unsigned index = 0; index < samples; index++)
        data_words[index] = UINT64_C(0x698f139b75a1d3e2) + index;
    if (setvbuf(stdout, NULL, _IOLBF, 0) != 0)
        return 2;
    shared = mmap(NULL, sizeof(*shared), PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
    if (shared == MAP_FAILED)
        return 2;
    uint64_t isar1 = 0, isar2 = 0;
    pauth_level = detect_pauth_level(&isar1, &isar2);

    if (argc >= 3 && strcmp(argv[1], "--exec-child") == 0)
        return exec_child_main(argc, argv);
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

    unsigned long hwcap = getauxval(AT_HWCAP);
    printf("{\"type\":\"suite\",\"schema\":1,\"fixture\":\"pauth\",\"hwcap_paca\":%s,"
           "\"hwcap_pacg\":%s,\"hwcap_cpuid\":%s,\"pauth_level\":%d,"
           "\"isar1\":\"%016" PRIx64 "\",\"isar2\":\"%016" PRIx64 "\"}\n",
           hwcap & HWCAP_PACA ? "true" : "false", hwcap & HWCAP_PACG ? "true" : "false",
           hwcap & HWCAP_CPUID ? "true" : "false", pauth_level, isar1, isar2);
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
