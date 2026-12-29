package main

import (
	"database/sql"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/killabayte/neoEpyks/internal/store"
)

func TestTheAddressOfAnInvitation(t *testing.T) {
	for _, c := range []struct{ environment, flag, want, home string }{
		{"", "", "http://localhost:8080/#invite=", "localhost"},
		{"https://call.example.org", "", "https://call.example.org/#invite=", "call.example.org"},
		{"https://call.example.org", "https://other.example.org", "https://other.example.org/#invite=", "other.example.org"},
		{"http://call.example.org", "", "", ""},
		{"call.example.org", "", "", ""},
		{"https://", "", "", ""},
	} {
		db := filepath.Join(t.TempDir(), "household.db")
		household, err := store.Create(db)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { household.Close() })
		t.Setenv("NEOD_URL", c.environment)
		args := []string{"-db", db}
		if c.flag != "" {
			args = append(args, "-url", c.flag)
		}
		link, err := printed(t, func() error { return invite(args) })
		if c.want == "" {
			if err == nil || link != "" {
				t.Errorf("%+v: %q, %v", c, link, err)
			}
			continue
		}
		token, found := strings.CutPrefix(strings.TrimSpace(link), c.want)
		if err != nil || !found {
			t.Errorf("%+v: %q, %v", c, link, err)
			continue
		}
		if err := household.Join(token, "browser", "Anna"); err != nil {
			t.Error(err)
		}
		raw, _ := sql.Open("sqlite", db)
		var home string
		if err := raw.QueryRow("SELECT home FROM accounts").Scan(&home); err != nil || home != c.home {
			t.Errorf("%+v: Anna belongs to %q, %v", c, home, err)
		}
		raw.Close()
	}
}

func TestWhatPushServicesLearnAboutTheServer(t *testing.T) {
	for address, want := range map[string]string{
		"":                         "https://localhost",
		"http://localhost:8080":    "https://localhost",
		"https://":                 "https://localhost",
		"https://call.example.org": "https://call.example.org",
		"https://me:secret@call.example.org:8443/way?key=secret#secret": "https://call.example.org:8443",
	} {
		if got := contact(address); got != want {
			t.Errorf("%q: %q, want %q", address, got, want)
		}
	}
}

// printed returns what a command writes to the standard output.
func printed(t *testing.T, run func() error) (string, error) {
	t.Helper()
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	before := os.Stdout
	os.Stdout = writer
	failed := run()
	os.Stdout = before
	writer.Close()
	text, _ := io.ReadAll(reader)
	return string(text), failed
}
