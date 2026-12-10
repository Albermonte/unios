// Usage: stage-prewarm FIRMWARE_ROOT PROBE [USER] [DELAY_SECONDS]
// Adds one run-at-load job for the probe to launchd's job cache, so the probe starts inside
// the same launchd, SpringBoard and RunningBoard as the rest of the boot. It grants nothing:
// the job names a user and a program, and the probe keeps its own (empty) entitlements.
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strconv"

	"github.com/blacktop/go-plist"
)

const jobKey = "/System/Library/LaunchDaemons/dev.unios.prewarm.plist"
const programPath = "/usr/local/bin/unios-prewarm"

func job(user string, delay int) map[string]any {
	return map[string]any{
		"Label":            "dev.unios.prewarm",
		"ProgramArguments": []any{programPath, strconv.Itoa(delay)},
		"UserName":         user,
		"RunAtLoad":        true,
		"KeepAlive":        false,
		"ProcessType":      "Standard",
	}
}

func stage(root, probe, user string, delay int) error {
	cache := filepath.Join(root, "System/Library/xpc/launchd.plist")
	info, err := os.Stat(cache)
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(cache)
	if err != nil {
		return err
	}
	var document map[string]any
	if _, err := plist.Unmarshal(raw, &document); err != nil {
		return fmt.Errorf("decode job cache: %w", err)
	}
	jobs, ok := document["LaunchDaemons"].(map[string]any)
	if !ok {
		return fmt.Errorf("job cache has no LaunchDaemons dictionary")
	}
	want := job(user, delay)
	if existing, ok := jobs[jobKey]; ok && reflect.DeepEqual(existing, want) {
		fmt.Println("job already staged")
	}
	jobs[jobKey] = want
	data, err := os.ReadFile(probe)
	if err != nil {
		return err
	}
	replacement, err := plist.Marshal(document, plist.BinaryFormat)
	if err != nil {
		return fmt.Errorf("encode job cache: %w", err)
	}
	backup := cache + ".unios-prewarm.orig"
	if _, err := os.Stat(backup); os.IsNotExist(err) {
		if err := replaceFile(backup, raw, info.Mode().Perm()); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(filepath.Join(root, "usr/local/bin"), 0o755); err != nil {
		return err
	}
	if err := replaceFile(filepath.Join(root, programPath), data, 0o755); err != nil {
		return err
	}
	return replaceFile(cache, replacement, info.Mode().Perm())
}

func unstage(root string) error {
	cache := filepath.Join(root, "System/Library/xpc/launchd.plist")
	backup := cache + ".unios-prewarm.orig"
	if err := os.Rename(backup, cache); err != nil {
		return err
	}
	return os.Remove(filepath.Join(root, programPath))
}

func replaceFile(path string, data []byte, mode os.FileMode) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".unios-prewarm-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if _, err := file.Write(data); err != nil {
		return err
	}
	if err := file.Chmod(mode); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

func main() {
	if len(os.Args) == 3 && os.Args[1] == "--unstage" {
		if err := unstage(os.Args[2]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) < 3 || len(os.Args) > 5 {
		fmt.Fprintf(os.Stderr, "Usage: %s FIRMWARE_ROOT PROBE [USER] [DELAY_SECONDS]\n       %s --unstage FIRMWARE_ROOT\n", os.Args[0], os.Args[0])
		os.Exit(2)
	}
	user, delay := "mobile", 30
	if len(os.Args) > 3 {
		user = os.Args[3]
	}
	if len(os.Args) > 4 {
		n, err := strconv.Atoi(os.Args[4])
		if err != nil || n < 0 {
			fmt.Fprintln(os.Stderr, "DELAY_SECONDS must be a non-negative integer")
			os.Exit(2)
		}
		delay = n
	}
	if err := stage(os.Args[1], os.Args[2], user, delay); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
