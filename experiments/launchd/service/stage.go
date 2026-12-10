package main

import (
	"embed"
	"fmt"
	"os"
	"path/filepath"
	"reflect"

	"github.com/blacktop/go-plist"
)

//go:embed dev.unios.mach-client.plist dev.unios.mach-service.plist
var templates embed.FS

type program struct {
	path string
	data []byte
}

func stage(root, binaries string) error {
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

	var programs []program
	for _, role := range []string{"service", "client"} {
		name := "dev.unios.mach-" + role + ".plist"
		data, err := templates.ReadFile(name)
		if err != nil {
			return err
		}
		var job map[string]any
		if _, err := plist.Unmarshal(data, &job); err != nil {
			return fmt.Errorf("decode %s: %w", name, err)
		}
		key := "/System/Library/LaunchDaemons/" + name
		if existing, ok := jobs[key]; ok && !reflect.DeepEqual(existing, job) {
			return fmt.Errorf("job already exists with different settings: %s", key)
		}
		jobs[key] = job

		binary := "unios-mach-" + role
		data, err = os.ReadFile(filepath.Join(binaries, binary))
		if err != nil {
			return err
		}
		programs = append(programs, program{filepath.Join(root, "usr/local/bin", binary), data})
	}

	replacement, err := plist.Marshal(document, plist.BinaryFormat)
	if err != nil {
		return fmt.Errorf("encode job cache: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(root, "usr/local/bin"), 0755); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(root, "private/var/tmp"), 0755); err != nil {
		return err
	}
	for _, executable := range programs {
		if err := replaceFile(executable.path, executable.data, 0755); err != nil {
			return err
		}
	}
	// Publish both jobs together once both target programs are in place.
	return replaceFile(cache, replacement, info.Mode().Perm())
}

func replaceFile(path string, data []byte, mode os.FileMode) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".unios-mach-*")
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
	if len(os.Args) != 3 {
		fmt.Fprintf(os.Stderr, "Usage: %s FIRMWARE_ROOT BINARIES_DIR\n", os.Args[0])
		os.Exit(2)
	}
	if err := stage(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
