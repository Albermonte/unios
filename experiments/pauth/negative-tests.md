# Pointer authentication failure and key-lifecycle probe

`pauth.c` and `pauth.S` build one static AArch64 Linux ELF. It adds the negative and lifecycle cases that the [baseline probe](../arm64e/README.md) does not cover. The baseline checks key readback and valid signing with keys enabled and disabled. This probe checks that a wrong modifier or key actually fails, that disabling a key also turns off authentication, and that keys and the enabled-key mask follow Linux's fork, exec, clone and `PR_PAC_RESET_KEYS` rules. The other files in this directory belong to the implementation work and are not part of the probe.

| Case | What must happen |
|---|---|
| `fail.blraa.modifier` | `BLRAA` with the wrong modifier fails. The matching modifier returns. |
| `fail.blrab.key` | `BLRAB` on an IA-signed pointer fails. An IB-signed pointer returns. |
| `fail.autia.modifier` | Standalone `AUTIA` with the wrong modifier fails. |
| `fail.autdb.key` | Standalone `AUTDB` on a DA-signed pointer fails. |
| `fail.ldraa.key` | `LDRAA` on a `PACDZB` pointer fails. A `PACDZA` pointer loads. |
| `fail.retab.modifier` | `RETAB` after SP moved 16 bytes since `PACIBSP` fails. |
| `disabled.wrong_auth_returns` | With all four keys disabled, the six wrong operations above all return correct values. |
| `disabled.partial_ia` | With only IA disabled, a wrong IA modifier returns and a wrong IB modifier still fails. |
| `fork.keys_inherited` | The child's IA, IB, DA and DB signatures equal the parent's. The child authenticates a parent pointer. |
| `fork.mask_inherited` | A parent mask of IB and DB passes to the child. In the child, IA and DA signing does nothing. |
| `exec.rekey` | After exec, the mask is 15 and all four keys sign differently. A pointer signed before exec fails. |
| `exec.mask_reset` | Disable all keys, then exec. The new image reads mask 15 and every key signs again. |
| `reset.ia_only` | `PR_PAC_RESET_KEYS(IA)` changes IA only. An old IA pointer fails and a new one returns. |
| `thread.keys_shared` | A new thread signs the same as its creator for all four keys. |
| `thread.mask_inherited` | A thread created after IA was disabled reads mask 14. IA signing does nothing there. |
| `thread.local_auth` | A worker disables its keys and a wrong `BLRAA` there returns. The main thread's wrong `BLRAA` still fails while that worker is alive. |

Linux sources for the expected behavior: [pointer-authentication.rst](https://cdn.kernel.org/doc/html/v6.17/arch/arm64/pointer-authentication.html) says exec generates new keys and resets the mask to all enabled. Threads share keys, fork preserves them, and fork and clone inherit the mask. `do_el0_fpac` in `arch/arm64/kernel/traps.c` raises `SIGILL` with `ILL_ILLOPN` at the faulting PC. Both were checked in the Linux 7.3.8 tarball in the lab directory.

## How failure is judged

The probe runs each failing operation in a forked process that has `SIGILL`, `SIGSEGV` and `SIGBUS` handlers. The handler records the signal number, `si_code` and `si_addr`, and whether the fault happened inside the operation. The expected failure depends on the pointer-authentication level read from `ID_AA64ISAR1_EL1` (API, APA) and `ID_AA64ISAR2_EL1` (APA3) through Linux's ID-register emulation:

- **Level 4 (FEAT_FPAC) or higher, standalone `AUT*`:** `SIGILL`/`ILL_ILLOPN`, with `si_addr` at the `AUT` instruction.
- **Levels 1 to 3, standalone `AUT*`:** the instruction returns a pointer different from the original.
- **Level 5 (FEAT_FPACCOMBINE), combined `BLRA*`, `LDRA*` and `RETAB`:** `SIGILL`/`ILL_ILLOPN` at the instruction.
- **Below level 5, combined instructions:** `SIGSEGV` during the operation.
- **Unknown level:** either shape is accepted.

An unimplemented instruction produces `ILL_ILLOPC`, and a fault outside the operation has the wrong phase. Neither counts as an authentication failure. Before each failure check, the probe makes sure the correct and wrong signatures really differ, so a PAC collision cannot make a wrong-key or wrong-modifier case pass by chance. Exec cases pass the parent's signatures to the new image on the command line. The binary is non-PIE, so its addresses stay the same across exec.

Output follows the baseline's NDJSON format (`suite`, `start`, `check`, `result`, `summary`). It adds `observe` records that give each isolated operation's outcome. `suite` also reports `pauth_level` and the raw ID registers. Exit 0 means every selected case passed, 1 means at least one failed, and 2 means a usage error. `--list` and `--case NAME` work as in the baseline. Run the ELF by absolute path: exec cases use `/proc/self/exe` and fall back to `argv[0]`.

## Build

```sh
gcc -O2 -Wall -Wextra -Werror -std=c11 -march=armv8-a -mbranch-protection=none \
  -static -pthread pauth.c pauth.S -o pauth-probe
```

## Native reference

All 16 cases passed on Linux 7.0.14-linuxkit AArch64 (Docker on an Apple M2 Pro), and a replay also exited 0. The build used GCC Ubuntu 13.3.0-6ubuntu2~24.04.1 in `undroid-kernel-build:latest`. The CPU reports `ID_AA64ISAR1_EL1` = `0000101110211402`, which is API 4, so `pauth_level` is 4 (FEAT_FPAC without FPACCOMBINE). The standalone `AUTIA` and `AUTDB` failures raised `SIGILL`/`ILL_ILLOPN` at the instruction. All combined-instruction failures raised `SIGSEGV`/`SEGV_MAPERR`.

As a control, a temporary copy was built where `wrong_modifier` returns the matching modifier. The four modifier-dependent failure cases then failed, and the suite exited 1. The wrong-key cases were unaffected, as expected.

The tested ELF is `/tmp/unios-pauth.aX6KYETj/pauth/pauth-probe`, SHA-256 `bcba4e6f6a0a74ce608d4c388e1a46a3d4647b790d532468733fc212f31a8fd0`. See [native JSONL](../../evidence/pauth/native.jsonl) and the [transcript](../../evidence/pauth/native-run.txt). In the transcript, the `exit=` line after `--case exec.rekey | tail` and the one after the control's `grep` give the pipeline's status, not the probe's. The probe's own statuses are on the `expected=` lines.
