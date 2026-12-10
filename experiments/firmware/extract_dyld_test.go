package main

import (
	"os"
	"testing"
)

func TestExtractDyld(t *testing.T) {
	im, err := openImage(os.Getenv("SYSTEM_AEA"))
	if err != nil {
		t.Fatal(err)
	}
	defer im.Close()
	r, err := im.reader()
	if err != nil {
		t.Fatal(err)
	}
	f, err := r.Lookup("/usr/lib/dyld")
	if err != nil {
		t.Fatal(err)
	}
	e := &extractor{}
	if err := e.file(r, make([]byte, 1<<20), fileJob{f.ID, os.Getenv("DYLD_OUT"), "usr/lib/dyld"}); err != nil {
		t.Fatal(err)
	}
}
