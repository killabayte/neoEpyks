package store

import (
	"bytes"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// rows returns what a query finds, one string for each row.
func rows(t *testing.T, db *sql.DB, query string, args ...any) []string {
	t.Helper()
	found, err := db.Query(query, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer found.Close()
	columns, _ := found.Columns()
	values, targets := make([]any, len(columns)), make([]any, len(columns))
	for i := range values {
		targets[i] = &values[i]
	}
	all := []string{}
	for found.Next() {
		if err := found.Scan(targets...); err != nil {
			t.Fatal(err)
		}
		all = append(all, fmt.Sprintf("%#v", values))
	}
	if err := found.Err(); err != nil {
		t.Fatal(err)
	}
	return all
}

func names(t *testing.T, folder string) (all []string) {
	t.Helper()
	files, err := os.ReadDir(folder)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		all = append(all, file.Name())
	}
	return all
}

func opened(t *testing.T, path string) *Store {
	t.Helper()
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func TestABackupOfAHouseholdInUse(t *testing.T) {
	s, path := household(t)
	anna, peter, maria := joined(t, s, "Anna", ""), joined(t, s, "Peter", ""), joined(t, s, "Maria", "")
	lost := joined(t, s, "Tablet", maria.ID)
	if err := s.Revoke(lost.Device); err != nil {
		t.Fatal(err)
	}
	other := opened(t, path) // as another process would
	conversations := []struct {
		s    *Store
		from Session
		room string
	}{{s, anna, direct(t, s, anna, peter)}, {other, maria, direct(t, s, maria, anna)}}
	events := "SELECT * FROM events WHERE room_id = ? ORDER BY seq"

	stop := make(chan struct{})
	var writers sync.WaitGroup
	for _, c := range conversations {
		writers.Go(func() {
			for n := 1; ; n++ {
				select {
				case <-stop:
					return
				case <-time.After(time.Millisecond): // or one writer never lets the other one in
				}
				var err error
				if n%10 == 0 {
					err = c.s.Record(c.room, c.from, fmt.Sprintf("call %d", n), "ended", n)
				} else {
					_, _, err = c.s.Send(c.room, c.from, text(n, fmt.Sprintf("%s says %d", c.from.Name, n)))
				}
				if err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	finish := sync.OnceFunc(func() { close(stop); writers.Wait() })
	defer finish()
	for _, c := range conversations {
		for deadline := time.Now().Add(20 * time.Second); len(rows(t, s.db, events, c.room)) < 2*PageSize; time.Sleep(10 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("nobody writes")
			}
		}
		if _, err := s.See(c.room, anna.ID, 7); err != nil {
			t.Fatal(err)
		}
	}

	var before []int
	for _, c := range conversations {
		before = append(before, len(rows(t, s.db, events, c.room)))
	}
	folder := t.TempDir()
	file := filepath.Join(folder, "family?.db")
	saved, err := Backup(path, file)
	if err != nil {
		t.Fatal(err)
	}
	finish()
	if found := names(t, folder); !slices.Equal(found, []string{"family?.db"}) {
		t.Errorf("a backup is one file, found %q", found)
	}
	if info, _ := os.Stat(file); info.Mode().Perm() != 0o600 {
		t.Errorf("the backup has mode %v", info.Mode())
	}

	elsewhere := filepath.Join(t.TempDir(), "restored.db")
	restored, err := Restore(file, elsewhere)
	if err != nil {
		t.Fatal(err)
	}
	copy := opened(t, elsewhere)
	for i, c := range conversations {
		all, kept := rows(t, s.db, events, c.room), rows(t, copy.db, events, c.room)
		if len(kept) < before[i] || len(kept) > len(all) || !slices.Equal(kept, all[:len(kept)]) {
			t.Errorf("%s: %d events, before the backup %d, at the end %d, or they differ", c.from.Name, len(kept), before[i], len(all))
		}
	}
	for _, query := range []string{"SELECT * FROM accounts ORDER BY id", "SELECT * FROM devices ORDER BY id",
		"SELECT * FROM rooms ORDER BY id", "SELECT * FROM members ORDER BY room_id, account_id", "SELECT * FROM invites ORDER BY device_id"} {
		if before, after := rows(t, s.db, query), rows(t, copy.db, query); !slices.Equal(before, after) {
			t.Errorf("%s:\n%s\nwant\n%s", query, strings.Join(after, "\n"), strings.Join(before, "\n"))
		}
	}
	want := Summary{3, len(rows(t, copy.db, "SELECT 1 FROM events WHERE call IS NULL"))}
	if saved != want || restored != want {
		t.Errorf("printed %+v and %+v, want %+v", saved, restored, want)
	}
}

func TestABackupInTheMiddleOfAWrite(t *testing.T) {
	s, path := household(t)
	joined(t, s, "Anna", "")
	file := filepath.Join(t.TempDir(), "family.db")
	if err := s.write(func(tx *sql.Tx) error {
		if _, err := tx.Exec("INSERT INTO accounts VALUES ('P', 'example.org', 'Peter', 1)"); err != nil {
			return err
		}
		sum, err := Backup(path, file)
		if sum.People != 1 {
			t.Errorf("the backup has %d people", sum.People)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if found := rows(t, s.db, "SELECT 1 FROM accounts"); len(found) != 2 {
		t.Errorf("the household has %d people", len(found))
	}
}

func TestARestoredHousehold(t *testing.T) {
	s, path := household(t)
	token := invited(t, s, "")
	if err := s.Join(token, "phone", "Anna"); err != nil {
		t.Fatal(err)
	}
	anna, _ := s.Who("phone")
	peter, tablet := joined(t, s, "Peter", ""), joined(t, s, "Tablet", anna.ID)
	room := direct(t, s, anna, peter)
	sent, _, err := s.Send(room, anna, text(1, "Hello"))
	if err := errors.Join(err, s.Revoke(tablet.Device)); err != nil {
		t.Fatal(err)
	}
	unused := []string{invited(t, s, ""), invited(t, s, anna.ID)}
	keys, _ := s.PushKeys(func() (PushKeys, error) { return PushKeys{"public", "private"}, nil })
	if err := s.Subscribe(Push{anna.Device, "https://push-address", "push-key", "push-secret", "en"}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("ANALYZE"); err != nil { // the operator may do that
		t.Fatal(err)
	}
	file, elsewhere := filepath.Join(t.TempDir(), "family.db"), filepath.Join(t.TempDir(), "restored.db")
	if _, err := Backup(path, file); err != nil {
		t.Fatal(err)
	}
	kept, _ := os.ReadFile(file)
	if _, err := Restore(file, elsewhere); err != nil {
		t.Fatal(err)
	}
	if after, _ := os.ReadFile(file); !bytes.Equal(kept, after) {
		t.Error("restoring changed the backup")
	}

	restored, _ := os.ReadFile(elsewhere)
	for _, secret := range []string{"push-address", "push-key", "push-secret"} {
		if !bytes.Contains(kept, []byte(secret)) || bytes.Contains(restored, []byte(secret)) {
			t.Errorf("%s: only the backup should have it", secret)
		}
	}

	r := opened(t, elsewhere)
	if who, err := r.Who("phone"); err != nil || who != anna {
		t.Errorf("Anna is %+v, %v", who, err)
	}
	if _, err := r.Who("Tablet" + anna.ID); !errors.Is(err, ErrNoSession) {
		t.Errorf("the revoked device: %v", err)
	}
	for _, link := range unused {
		if err := r.Join(link, "stranger", "Eve"); !errors.Is(err, ErrInvite) {
			t.Errorf("an unused invitation: %v", err)
		}
	}
	// Browsers listen only to the old key, but perhaps not any more.
	if same, err := r.PushKeys(nil); err != nil || same != keys {
		t.Errorf("the key: %+v, %v", same, err)
	}
	if left, err := r.Pushes(anna.ID); err != nil || len(left) > 0 {
		t.Errorf("still rings at %+v, %v", left, err)
	}
	// The answers to these requests were lost before the backup.
	if err := r.Join(token, "phone", "Anna"); err != nil {
		t.Errorf("repeated invitation: %v", err)
	}
	if again, _, err := r.Send(room, anna, text(1, "Hello")); err != nil || again != sent {
		t.Errorf("repeated message: %+v, %v, want %+v", again, err, sent)
	}
	if next, _, err := r.Send(room, peter, text(1, "Hi")); err != nil || next.Seq != 2 {
		t.Errorf("next message: %+v, %v", next, err)
	}
}

func TestABackupAfterTheServerWasKilled(t *testing.T) {
	s, path := household(t)
	joined(t, s, "Anna", "")
	// What is on the disk while the server runs. The last changes are only in the journal.
	folder := t.TempDir()
	left := filepath.Join(folder, "left.db")
	for _, suffix := range []string{"", "-wal"} {
		data, err := os.ReadFile(path + suffix)
		if err != nil || len(data) == 0 {
			t.Fatal(suffix, err)
		}
		os.WriteFile(left+suffix, data, 0o600)
	}
	if sum, err := Backup(left, filepath.Join(folder, "family.db")); err != nil || sum.People != 1 {
		t.Errorf("Backup = %+v, %v", sum, err)
	}
}

func TestWhatIsNotTakenForABackup(t *testing.T) {
	s, path := household(t)
	anna, peter := joined(t, s, "Anna", ""), joined(t, s, "Peter", "")
	room := direct(t, s, anna, peter)
	for n := range 200 {
		if _, _, err := s.Send(room, anna, text(n, strings.Repeat("long ", 50))); err != nil {
			t.Fatal(err)
		}
	}
	good := filepath.Join(t.TempDir(), "good.db")
	if _, err := Backup(path, good); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(good)
	change := func(statements string) func(string) {
		return func(file string) {
			os.WriteFile(file, data, 0o600)
			db, err := sql.Open("sqlite", file)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if _, err := db.Exec(statements); err != nil {
				t.Fatal(err)
			}
		}
	}
	middle := len(data) / 2 / 4096 * 4096
	for name, c := range map[string]struct {
		make func(file string)
		want string
	}{
		"missing":   {func(string) {}, "no such file"},
		"a folder":  {func(file string) { os.Mkdir(file, 0o700) }, "is not a file"},
		"empty":     {func(file string) { os.WriteFile(file, nil, 0o600) }, "not a neoEpyks household"},
		"a text":    {func(file string) { os.WriteFile(file, []byte(strings.Repeat("Dear family, ", 99)), 0o600) }, "not a database"},
		"no schema": {change("PRAGMA user_version = 0"), "not a neoEpyks household"},
		"foreign":   {change("ALTER TABLE accounts RENAME COLUMN home TO place"), "not a neoEpyks household"},
		"newer":     {change("PRAGMA user_version = 99"), "newer neod"},
		"mixed":     {change("PRAGMA user_version = 2"), "not a neoEpyks household"},
		"cut off":   {func(file string) { os.WriteFile(file, data[:middle], 0o600) }, ""},
		"damaged": {func(file string) {
			os.WriteFile(file, slices.Concat(data[:middle], make([]byte, 4096), data[middle+4096:]), 0o600)
		}, "malformed"},
		"a message of nobody": {change("PRAGMA foreign_keys = off; DELETE FROM devices"), "damaged"},
		"an impossible value": {change("PRAGMA ignore_check_constraints = on; PRAGMA writable_schema = on; " +
			"UPDATE sqlite_schema SET sql = replace(sql, 'version          INTEGER', 'version          TEXT') WHERE name = 'events'"), "damaged"},
	} {
		t.Run(name, func(t *testing.T) {
			folder, target := t.TempDir(), t.TempDir()
			file := filepath.Join(folder, "family.db")
			c.make(file)
			for what, run := range map[string]func(string, string) (Summary, error){"Backup": Backup, "Restore": Restore} {
				if _, err := run(file, filepath.Join(target, "new.db")); err == nil || !strings.Contains(err.Error(), c.want) {
					t.Errorf("%s: %v, want %q", what, err, c.want)
				}
				if left := names(t, target); len(left) > 0 {
					t.Errorf("%s left %q", what, left)
				}
			}
		})
	}
}

func TestNothingIsOverwritten(t *testing.T) {
	s, path := household(t)
	joined(t, s, "Anna", "")
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		folder := t.TempDir()
		file, target := filepath.Join(folder, "family.db"), filepath.Join(folder, "new.db")
		if _, err := Backup(path, file); err != nil {
			t.Fatal(err)
		}
		os.WriteFile(target+suffix, []byte("mine"), 0o600)
		before := names(t, folder)
		for what, run := range map[string]func() (Summary, error){
			"Backup":  func() (Summary, error) { return Backup(path, target) },
			"Restore": func() (Summary, error) { return Restore(file, target) },
		} {
			if _, err := run(); err == nil || !strings.Contains(err.Error(), "new.db"+suffix+" exists") {
				t.Errorf("%s beside %q: %v", what, suffix, err)
			}
			if data, _ := os.ReadFile(target + suffix); string(data) != "mine" || !slices.Equal(names(t, folder), before) {
				t.Errorf("%s changed the folder: %q, %q", what, data, names(t, folder))
			}
		}
		if suffix == "" {
			continue
		}
		// Somebody ran a server on the backup.
		os.WriteFile(file+suffix, nil, 0o600)
		link := filepath.Join(t.TempDir(), "latest.db")
		if err := os.Symlink(file, link); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{file, link} {
			if _, err := Restore(name, filepath.Join(folder, "third.db")); err == nil || !strings.Contains(err.Error(), "not a finished backup") {
				t.Errorf("%s with %q: %v", filepath.Base(name), suffix, err)
			}
		}
	}
}

func TestTwoCommandsForOneName(t *testing.T) {
	s, path := household(t)
	joined(t, s, "Anna", "")
	for range 20 {
		folder := t.TempDir()
		file := filepath.Join(folder, "family.db")
		var results [2]error
		var both sync.WaitGroup
		for i := range results {
			both.Go(func() { _, results[i] = Backup(path, file) })
		}
		both.Wait()
		if (results[0] == nil) == (results[1] == nil) {
			t.Fatalf("results: %v", results)
		}
		if found := names(t, folder); !slices.Equal(found, []string{"family.db"}) {
			t.Fatalf("found %q", found)
		}
		if sum, err := Restore(file, filepath.Join(folder, "new.db")); err != nil || sum.People != 1 {
			t.Fatalf("Restore = %+v, %v", sum, err)
		}
	}
}

func TestBackupsOfOlderVersions(t *testing.T) {
	older := func(t *testing.T, version int, more string) string {
		path := filepath.Join(t.TempDir(), "old.db")
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		script := strings.Join(migrations[:version], "\n") + fmt.Sprintf(`
			PRAGMA user_version = %d;
			INSERT INTO accounts VALUES ('A', 'example.org', 'Anna', 1), ('P', 'example.org', 'Peter', 2);
			INSERT INTO devices VALUES ('a', 'A', x'01', 1, NULL), ('p', 'P', x'02', 2, 3);`, version)
		if _, err := db.Exec(script + more); err != nil {
			t.Fatal(err)
		}
		return path
	}
	messages := `INSERT INTO rooms (id, home, pair, created_at) VALUES ('R', 'example.org', 'A P', 1);
		INSERT INTO members VALUES ('R', 'A', 0), ('R', 'P', 1);
		INSERT INTO events (room_id, seq, sender_device_id, message_id, version, payload, committed_at)
			VALUES ('R', 1, 'a', 'x', 1, 'Hello', 1), ('R', 2, 'p', 'y', 1, 'Hi', 2);`
	calls := `INSERT INTO events VALUES ('R', 3, 'a', 'z', 0, '', 3, 'ended', 60);`
	group := `INSERT INTO accounts VALUES ('M', 'example.org', 'Maria', 3);
		INSERT INTO rooms VALUES ('G', 'example.org', NULL, 1, 'Family', 'A');
		INSERT INTO members VALUES ('G', 'A', 0), ('G', 'P', 0), ('G', 'M', 0);`
	for version, c := range map[int]struct {
		more string
		want Summary
	}{1: {"", Summary{2, 0}}, 2: {messages, Summary{2, 2}}, 3: {messages + calls, Summary{2, 2}}, 4: {messages + calls + group, Summary{3, 2}}} {
		path := older(t, version, c.more)
		before, _ := os.ReadFile(path)
		file, elsewhere := filepath.Join(t.TempDir(), "family.db"), filepath.Join(t.TempDir(), "restored.db")
		if sum, err := Backup(path, file); err != nil || sum != c.want {
			t.Errorf("schema %d: Backup = %+v, %v, want %+v", version, sum, err, c.want)
		}
		if after, _ := os.ReadFile(path); !bytes.Equal(before, after) {
			t.Errorf("schema %d: the backup changed the household", version)
		}
		raw, _ := sql.Open("sqlite", file)
		if found := rows(t, raw, "PRAGMA user_version"); !strings.Contains(found[0], fmt.Sprint(version)) {
			t.Errorf("schema %d became %s", version, found)
		}
		raw.Close()
		if sum, err := Restore(file, elsewhere); err != nil || sum != c.want {
			t.Errorf("schema %d: Restore = %+v, %v, want %+v", version, sum, err, c.want)
			continue
		}
		r := opened(t, elsewhere)
		if room, err := r.Direct("A", "P"); err != nil || version > 1 && room != "R" {
			t.Errorf("schema %d: the conversation is %q, %v", version, room, err)
		} else if events, err := r.Events(room, "A", -1); err != nil || len(events) != []int{0, 0, 2, 3, 3}[version] {
			t.Errorf("schema %d: %+v, %v", version, events, err)
		}
		if list, err := r.Contacts("P"); err != nil || version == 4 && (len(list) != 2 || list[1].Name != "Family" || len(list[1].Members) != 3) {
			t.Errorf("schema %d: Peter sees %+v, %v", version, list, err)
		}
		devices := []Device{}
		r.EachDevice(func(_ Person, d Device) { devices = append(devices, d) })
		if want := []Device{{"a", time.Unix(1, 0), false}, {"p", time.Unix(2, 0), true}}; !reflect.DeepEqual(devices, want) {
			t.Errorf("schema %d: devices %+v", version, devices)
		}
	}

	// The second step cannot work here.
	folder := t.TempDir()
	if _, err := Restore(older(t, 1, "CREATE VIEW rooms AS SELECT 1"), filepath.Join(folder, "new.db")); err == nil {
		t.Error("half a migration was accepted")
	}
	if left := names(t, folder); len(left) > 0 {
		t.Errorf("left %q", left)
	}
}
