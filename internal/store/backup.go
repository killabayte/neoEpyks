package store

import (
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
)

// Summary lets the operator compare a household with its backup.
type Summary struct{ People, Messages int }

// Backup writes what a household holds at this moment into a new file, also while other processes write to it. The
// household itself does not change, nor does its schema.
func Backup(household, file string) (Summary, error) {
	return snapshot(household, file, func(_ *Store, version int) (int, error) { return version, nil })
}

// Restore makes a new household from a backup.
func Restore(file, household string) (Summary, error) {
	// SQLite looks for the journal beside the file itself, not beside a link to it.
	file, err := filepath.EvalSymlinks(file)
	if err != nil {
		return Summary{}, err
	}
	for _, companion := range companions(file) {
		if err := absent(companion); err != nil {
			return Summary{}, fmt.Errorf("%w, so %s is not a finished backup", err, file)
		}
	}
	return snapshot(file, household, func(s *Store, _ int) (int, error) {
		if err := s.migrate(); err != nil {
			return 0, err
		}
		// Somebody may have used the invitations after the backup, or turned the notifications off. A browser that still wants
		// them says so when its page is opened. Nothing of the addresses stays in the file, also not in the statistics.
		_, err := s.db.Exec(`PRAGMA secure_delete = ON;
			DELETE FROM invites WHERE device_id IS NULL; DELETE FROM pushes; ANALYZE pushes`)
		return len(migrations), err
	})
}

// snapshot copies one household into a new file, which gets its name only when everything is in it. prepare may change
// the copy before and returns its schema.
func snapshot(from, to string, prepare func(copy *Store, version int) (int, error)) (sum Summary, err error) {
	if err := regular(from); err != nil {
		return sum, err
	}
	// A journal that was left behind would bring its old household back into the new file.
	for _, file := range append(companions(to), to) {
		if err := absent(file); err != nil {
			return sum, err
		}
	}
	folder, err := filepath.Abs(filepath.Dir(to))
	if err != nil {
		return sum, err
	}
	part, err := os.CreateTemp(folder, filepath.Base(to)+".*.part") // nobody else can read it
	if err != nil {
		return sum, err
	}
	defer os.Remove(part.Name())
	part.Close()

	if err := vacuum(from, part.Name()); err != nil {
		return sum, fmt.Errorf("%s: %w", from, err)
	}
	db, err := connect(part.Name(), "rw", "DELETE") // one file, without a companion that holds the last changes
	if err != nil {
		return sum, err
	}
	s := &Store{db}
	version, err := s.verify()
	if err == nil {
		version, err = prepare(s, version)
	}
	if err == nil {
		sum, err = s.count(version)
	}
	if err := errors.Join(err, db.Close()); err != nil {
		return sum, fmt.Errorf("%s: %w", from, err)
	}

	// Whoever creates the file has the name. So the rename replaces nothing but this empty file, also on a memory stick,
	// where a hard link is not possible.
	name, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return sum, err
	}
	name.Close()
	if err := os.Rename(part.Name(), to); err != nil {
		return sum, errors.Join(err, os.Remove(to))
	}
	if err := confirm(folder); err != nil {
		return sum, fmt.Errorf("%s is complete, but the disk did not confirm that it keeps the name: %w", to, err)
	}
	return sum, nil
}

// confirm waits until the disk has the names of the files in a folder.
func confirm(folder string) error {
	directory, err := os.Open(folder)
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}

func companions(path string) []string {
	return []string{path + "-wal", path + "-shm", path + "-journal"}
}

func absent(path string) error {
	if _, err := os.Lstat(path); err == nil {
		return fmt.Errorf("%s exists", path)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// vacuum writes a consistent copy into an empty file and waits for the disk.
func vacuum(from, to string) error {
	db, err := connect(from, "ro", "")
	if err != nil {
		return err
	}
	defer db.Close()
	_, err = db.Exec("VACUUM INTO ?", to)
	return err
}

// verify makes sure that this is an undamaged household and returns its schema.
func (s *Store) verify() (int, error) {
	version, err := schema(s.db)
	if err != nil {
		return 0, err
	}
	foreign := errors.New("not a neoEpyks household")
	if version < 1 {
		return 0, foreign
	}
	model, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return 0, err
	}
	defer model.Close()
	model.SetMaxOpenConns(1) // each connection would have a memory of its own
	for _, migration := range migrations[:version] {
		if _, err := model.Exec(migration); err != nil {
			return 0, err
		}
	}
	expected, err := columns(model)
	if err != nil {
		return 0, err
	}
	present, err := columns(s.db)
	if err != nil {
		return 0, err
	}
	if !maps.Equal(expected, present) {
		return 0, foreign
	}

	var state string
	if err := s.db.QueryRow("PRAGMA integrity_check(1)").Scan(&state); err != nil {
		return 0, err
	} else if state != "ok" {
		return 0, fmt.Errorf("damaged: %s", state)
	}
	var orphans int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM pragma_foreign_key_check").Scan(&orphans); err != nil {
		return 0, err
	} else if orphans > 0 {
		return 0, fmt.Errorf("damaged: %d rows belong to nothing", orphans)
	}
	return version, nil
}

func columns(db *sql.DB) (map[string]bool, error) {
	// ANALYZE adds tables of its own.
	rows, err := db.Query(`SELECT t.name || '.' || c.name FROM sqlite_schema t, pragma_table_info(t.name) c
		WHERE t.type = 'table' AND t.name NOT GLOB 'sqlite_stat[1-4]'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	all := map[string]bool{}
	for rows.Next() {
		var column string
		if err := rows.Scan(&column); err != nil {
			return nil, err
		}
		all[column] = true
	}
	return all, rows.Err()
}

// count also works for the schemas before there were messages and before there were calls.
func (s *Store) count(version int) (sum Summary, err error) {
	messages := "0"
	if version >= 2 {
		messages = "(SELECT COUNT(*) FROM events)"
	}
	if version >= 3 {
		messages = "(SELECT COUNT(*) FROM events WHERE call IS NULL)"
	}
	err = s.db.QueryRow("SELECT (SELECT COUNT(*) FROM accounts), "+messages).Scan(&sum.People, &sum.Messages)
	return sum, err
}
