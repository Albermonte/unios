#define _GNU_SOURCE
#include <errno.h>
#include <linux/prctl.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

#define IA PR_PAC_APIAKEY
#define IB PR_PAC_APIBKEY
#define DA PR_PAC_APDAKEY
#define DB PR_PAC_APDBKEY
#define ALL (IA | IB | DA | DB)

static uint64_t parent_ia[32], parent_ib[32];
static uint64_t parent_ga[4];
static volatile sig_atomic_t signal_ok;

static void check(int ok, const char *what)
{
	if (!ok) {
		fprintf(stderr, "FAIL %s (errno=%d)\n", what, errno);
		exit(1);
	}
}

static int get(void)
{
	return prctl(PR_PAC_GET_ENABLED_KEYS, 0UL, 0UL, 0UL, 0UL);
}

static int set(unsigned long keys, unsigned long enabled)
{
	return prctl(PR_PAC_SET_ENABLED_KEYS, keys, enabled, 0UL, 0UL);
}

static int rekey(unsigned long keys)
{
	return prctl(PR_PAC_RESET_KEYS, keys, 0UL, 0UL, 0UL);
}

static void sign(uint64_t *out, int ib)
{
	for (uint64_t i = 0; i < 32; ++i) {
		uint64_t pointer = 0x12345000 + 4*i;
		if (ib)
			asm volatile(".arch_extension pauth\n\tpacib %0, %1" : "+r"(pointer) : "r"(i));
		else
			asm volatile(".arch_extension pauth\n\tpacia %0, %1" : "+r"(pointer) : "r"(i));
		out[i] = pointer;
	}
}

static int matches(const uint64_t *old, int ib)
{
	uint64_t now[32];

	sign(now, ib);
	return !memcmp(now, old, sizeof(now));
}

static void generic_codes(uint64_t out[4])
{
	for (uint64_t i = 0; i < 4; i++) {
		uint64_t modifier = 0x7b28 + i * 31;
		asm volatile(".arch_extension pauth\n\tpacga %0, %1, %2"
			     : "=r"(out[i]) : "r"(i), "r"(modifier));
		check((uint32_t)out[i] == 0, "PACGA low 32 bits");
	}
	check(out[0] != out[1] || out[1] != out[2], "PACGA varies with input");
}

static int same_generic(const uint64_t old[4])
{
	uint64_t now[4];
	generic_codes(now);
	return memcmp(old, now, sizeof(now)) == 0;
}

static void *worker(void *unused)
{
	(void)unused;
	check(get() == (IA | IB), "pthread inherits mask");
	check(matches(parent_ia, 0) && matches(parent_ib, 1), "pthread inherits key bytes");
	check(set(ALL, 0) == 0 && get() == 0, "pthread changes own mask");
	check(same_generic(parent_ga), "PACGA inherited and active with address keys off");
	return NULL;
}

static void handler(int sig)
{
	(void)sig;
	signal_ok = get() == (IA | IB) && matches(parent_ia, 0) &&
		    set(DA, DA) == 0;
}

int main(int argc, char **argv)
{
	pthread_t thread;
	pid_t child;
	int status;

	if (argc == 2) {
		uint64_t old[32];
		uint64_t old_ga[4];
		check(get() == ALL, "exec resets mask");
		check(read(STDIN_FILENO, old, sizeof(old)) == sizeof(old), "read pre-exec signatures");
		check(!matches(old, 0), "exec regenerates IA");
		check(read(STDIN_FILENO, old_ga, sizeof(old_ga)) == sizeof(old_ga), "read pre-exec generic codes");
		check(!same_generic(old_ga), "exec regenerates GA");
		puts("PASS exec resets mask and rekeys");
		return 0;
	}

	check(get() == ALL, "default enables address keys");
	check(set(IA, IB) == -1 && errno == EINVAL, "reject enabled outside selection");
	check(set(16, 0) == -1 && errno == EINVAL, "reject generic key in address control");
	check(rekey(32) == -1 && errno == EINVAL, "reject unknown reset key");
	check(set(DA | DB, 0) == 0 && get() == (IA | IB), "set partial mask");
	sign(parent_ia, 0);
	sign(parent_ib, 1);
	generic_codes(parent_ga);
	check(pthread_create(&thread, NULL, worker, NULL) == 0, "start pthread");
	check(pthread_join(thread, NULL) == 0, "join pthread");
	check(get() == (IA | IB), "pthread mask remains isolated");

	check(signal(SIGUSR1, handler) != SIG_ERR && raise(SIGUSR1) == 0, "deliver signal");
	check(signal_ok && get() == (IA | IB | DA), "sigreturn keeps handler mask change");
	check(matches(parent_ia, 0), "signal preserves key bytes");
	check(set(DA, 0) == 0, "restore partial mask");
	puts("PASS pthread and signal");
	fflush(stdout);

	child = fork();
	check(child >= 0, "fork");
	if (!child) {
		uint64_t old[32];
		uint64_t after_ga_reset[4];
		int fds[2];

		check(get() == (IA | IB), "fork inherits mask");
		check(matches(parent_ia, 0) && matches(parent_ib, 1), "fork inherits key bytes");
		check(rekey(IA) == 0 && get() == (IA | IB), "reset preserves mask");
		check(!matches(parent_ia, 0) && matches(parent_ib, 1), "reset changes selected key");
		check(same_generic(parent_ga), "address-key reset preserves inherited GA");
		check(rekey(PR_PAC_APGAKEY) == 0 && !same_generic(parent_ga) &&
		      matches(parent_ib, 1) && get() == (IA | IB), "reset only GA");
		generic_codes(after_ga_reset);
		check(rekey(0) == 0 && !matches(parent_ib, 1), "reset zero rekeys all");
		check(!same_generic(after_ga_reset), "reset zero also rekeys GA");
		generic_codes(after_ga_reset);
		sign(old, 0);
		check(pipe(fds) == 0, "pipe");
		check(write(fds[1], old, sizeof(old)) == sizeof(old), "pass signatures to exec");
		check(write(fds[1], after_ga_reset, sizeof(after_ga_reset)) == sizeof(after_ga_reset),
		      "pass generic codes to exec");
		close(fds[1]);
		check(dup2(fds[0], STDIN_FILENO) == STDIN_FILENO, "exec stdin");
		if (fds[0] != STDIN_FILENO)
			close(fds[0]);
		execl(argv[0], argv[0], "exec", (char *)NULL);
		check(0, "exec");
	}
	check(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0,
	      "child completes lifecycle checks");
	check(get() == (IA | IB) && matches(parent_ia, 0) && matches(parent_ib, 1),
	      "child reset and exec leave parent state intact");
	puts("PASS fork inheritance and key reset");
	check(same_generic(parent_ga), "child changes preserve parent GA");
	puts("PASS PACGA output, mask independence, inheritance, reset and exec");
	return 0;
}
