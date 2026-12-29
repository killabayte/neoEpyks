package store

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func household(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "a household?.db")
	s, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s, path
}

func invited(t *testing.T, s *Store, account string) string {
	t.Helper()
	token, err := s.Invite("example.org", account)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func TestAnInvitationWorksOnce(t *testing.T) {
	s, _ := household(t)
	token := invited(t, s, "")
	if err := s.Join(token, "first", "\tAnna "); err != nil {
		t.Fatal(err)
	}
	// The answer was lost: the same browser asks again.
	if err := s.Join(token, "first", "Anna"); err != nil {
		t.Errorf("repeated request: %v", err)
	}
	if err := s.Join(token, "second", "Eve"); !errors.Is(err, ErrInvite) {
		t.Errorf("second browser: %v", err)
	}
	if err := s.Join("made up", "second", "Eve"); !errors.Is(err, ErrInvite) {
		t.Errorf("unknown invitation: %v", err)
	}
	if p, err := s.Who("first"); err != nil || p.Name != "Anna" {
		t.Errorf("Who = %+v, %v", p, err)
	}
	if others, err := s.Contacts(""); err != nil || len(others) != 1 {
		t.Errorf("people = %+v, %v", others, err)
	}
}

func TestTwoBrowsersRaceForOneInvitation(t *testing.T) {
	s, path := household(t)
	other, err := Open(path) // as another process would
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	for range 20 {
		token := invited(t, s, "")
		var results [2]error
		var both sync.WaitGroup
		for i, store := range []*Store{s, other} {
			both.Go(func() { results[i] = store.Join(token, token+string(rune('a'+i)), "Anna") })
		}
		both.Wait()
		if (results[0] == nil) == (results[1] == nil) || !errors.Is(errors.Join(results[:]...), ErrInvite) {
			t.Fatalf("results: %v", results)
		}
	}
}

func TestAnInvitationExpires(t *testing.T) {
	s, _ := household(t)
	token := invited(t, s, "")
	if _, err := s.db.Exec("UPDATE invites SET expires_at = ?", time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	if err := s.Join(token, "first", "Anna"); !errors.Is(err, ErrInvite) {
		t.Errorf("expired invitation: %v", err)
	}
}

func TestNames(t *testing.T) {
	s, _ := household(t)
	token := invited(t, s, "")
	for _, name := range []string{"", " \t ", "An\nna", "An\x1b[2Jna", "\xff", strings.Repeat("я", 41)} {
		if err := s.Join(token, "first", name); !errors.Is(err, ErrName) {
			t.Errorf("name %q: %v", name, err)
		}
	}
	// A refused name does not use up the link, and letters are counted, not bytes.
	if err := s.Join(token, "first", strings.Repeat("я", 40)); err != nil {
		t.Error(err)
	}
}

func TestAPersonLosesADeviceAndComesBack(t *testing.T) {
	s, _ := household(t)
	token := invited(t, s, "")
	if err := errors.Join(s.Join(token, "phone", "Anna"), s.Join(invited(t, s, ""), "peter", "Peter")); err != nil {
		t.Fatal(err)
	}
	anna, _ := s.Who("phone")
	devices := map[string]Device{}
	list := func() {
		clear(devices)
		if err := s.EachDevice(func(p Person, d Device) { devices[p.Name] = d }); err != nil {
			t.Fatal(err)
		}
	}
	list()
	push := Push{anna.Device, "https://push", "key", "secret", "en"}
	for _, want := range []bool{false, true} {
		if known, err := s.Subscribe(push); known != want || err != nil {
			t.Fatalf("known: %v, %v, want %v", known, err, want)
		}
	}
	if err := s.Revoke(devices["Anna"].ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Subscribe(push); !errors.Is(err, ErrNoDevice) {
		t.Errorf("a revoked device wants to hear of calls: %v", err)
	}
	if left := rows(t, s.db, "SELECT * FROM pushes"); len(left) > 0 {
		t.Errorf("a revoked device left %v", left)
	}
	if err := s.Revoke(devices["Anna"].ID); !errors.Is(err, ErrNoDevice) {
		t.Errorf("revoked twice: %v", err)
	}
	if _, err := s.Who("phone"); !errors.Is(err, ErrNoSession) {
		t.Errorf("revoked session: %v", err)
	}
	if err := s.Join(token, "phone", "Anna"); !errors.Is(err, ErrInvite) {
		t.Errorf("a repeated request brought a revoked device back: %v", err)
	}
	peter, _ := s.Who("peter")
	if others, _ := s.Contacts(peter.ID); len(others) != 0 {
		t.Errorf("Peter still sees %+v", others)
	}
	if list(); !devices["Anna"].Revoked {
		t.Error("Anna is missing from the list, nobody could find her account")
	}

	if err := s.Join(invited(t, s, anna.ID), "tablet", ""); err != nil {
		t.Fatal(err)
	}
	if again, err := s.Who("tablet"); err != nil || again.Person != anna.Person {
		t.Errorf("came back as %+v, %v, want %+v", again, err, anna)
	}
	if others, _ := s.Contacts(peter.ID); len(others) != 1 || others[0].Person != anna.Person {
		t.Errorf("Peter sees %+v", others)
	}
	if _, err := s.Invite("example.org", "nobody"); !errors.Is(err, ErrNoAccount) {
		t.Errorf("unknown account: %v", err)
	}
}

func TestTheFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "restored.db")
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.Join(invited(t, s, ""), "a-secret-of-the-browser", "Anna"); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		info, err := os.Stat(path + suffix)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Errorf("%s has mode %v", info.Name(), info.Mode())
		}
		if data, _ := os.ReadFile(path + suffix); strings.Contains(string(data), "a-secret-of-the-browser") {
			t.Errorf("%s contains a session secret", info.Name())
		}
	}
	folder := t.TempDir()
	before, _ := os.Stat(folder)
	if _, err := Open(folder); err == nil {
		t.Error("a directory was opened")
	}
	if after, _ := os.Stat(folder); after.Mode() != before.Mode() {
		t.Errorf("the directory changed from %v to %v", before.Mode(), after.Mode())
	}
	if _, err := Open(path + ".missing"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("missing file: %v", err)
	}
	if err := s.write(func(tx *sql.Tx) error { _, err := tx.Exec("PRAGMA user_version = 99"); return err }); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(path); err == nil || !strings.Contains(err.Error(), "newer") {
		t.Errorf("file of a newer version: %v", err)
	}
}
