// Package store keeps the household in one SQLite file.
package store

import (
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"

	_ "modernc.org/sqlite"
)

// Store can be open in several processes at once: `neod invite` works next to `neod serve`.
type Store struct{ db *sql.DB }

// Each entry brings the schema one version further. Entries that were released never change.
var migrations = []string{`
CREATE TABLE accounts (
	id         TEXT PRIMARY KEY,
	home       TEXT NOT NULL, -- the domain of the server that the person belongs to
	name       TEXT NOT NULL, -- shown, never used to find somebody
	created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE devices ( -- one browser of one person
	id           TEXT PRIMARY KEY,
	account_id   TEXT NOT NULL REFERENCES accounts (id),
	session_hash BLOB NOT NULL UNIQUE,
	created_at   INTEGER NOT NULL,
	revoked_at   INTEGER
) STRICT;
CREATE TABLE invites (
	token_hash BLOB PRIMARY KEY,
	home       TEXT NOT NULL,
	account_id TEXT REFERENCES accounts (id), -- NULL invites somebody new
	expires_at INTEGER NOT NULL,
	device_id  TEXT REFERENCES devices (id)   -- NULL until the link is used
) STRICT;`, `
CREATE TABLE rooms ( -- a conversation
	id         TEXT PRIMARY KEY,
	home       TEXT NOT NULL,
	pair       TEXT UNIQUE, -- both accounts of a direct conversation, the smaller ID first
	created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE members (
	room_id    TEXT NOT NULL REFERENCES rooms (id),
	account_id TEXT NOT NULL REFERENCES accounts (id),
	seen_seq   INTEGER NOT NULL DEFAULT 0, -- for this person only, not a read receipt
	PRIMARY KEY (room_id, account_id)
) STRICT;
CREATE TABLE events ( -- append-only
	room_id          TEXT NOT NULL REFERENCES rooms (id),
	seq              INTEGER NOT NULL,
	sender_device_id TEXT NOT NULL REFERENCES devices (id),
	message_id       TEXT NOT NULL,
	version          INTEGER NOT NULL,
	payload          TEXT NOT NULL,    -- never interpreted here
	committed_at     INTEGER NOT NULL, -- milliseconds
	PRIMARY KEY (room_id, seq),
	UNIQUE (sender_device_id, message_id)
) STRICT;`, `
ALTER TABLE events ADD COLUMN call TEXT; -- what became of a call, written by the server. NULL is a message
ALTER TABLE events ADD COLUMN seconds INTEGER;`, `
-- A group is a room without a pair. Its created_at counts milliseconds, like its messages.
ALTER TABLE rooms ADD COLUMN name TEXT; -- of a group, empty if nobody gave it one
ALTER TABLE rooms ADD COLUMN created_by TEXT REFERENCES accounts (id); -- NULL for a pair`, `
CREATE TABLE pushes ( -- where a browser wants to hear of calls while its page is closed
	device_id TEXT PRIMARY KEY REFERENCES devices (id),
	endpoint  TEXT NOT NULL UNIQUE, -- a secret, like the two keys
	p256dh    TEXT NOT NULL,
	auth      TEXT NOT NULL,
	language  TEXT NOT NULL
) STRICT;
CREATE TABLE push_keys ( -- the one pair of this household
	one     INTEGER PRIMARY KEY DEFAULT 1 CHECK (one = 1),
	public  TEXT NOT NULL,
	private TEXT NOT NULL
) STRICT;`}

// Create opens the household and starts a new one if the file is missing.
func Create(path string) (*Store, error) {
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	file.Close()
	return Open(path)
}

// Open opens an existing household. From then on only the owner of the file can read it, also after a restored copy.
func Open(path string) (*Store, error) {
	if err := protect(path); err != nil {
		return nil, err
	}
	for _, companion := range []string{path + "-wal", path + "-shm"} {
		if err := protect(companion); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	db, err := connect(path, "rw", "WAL")
	if err != nil {
		return nil, err
	}
	s := &Store{db}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return s, nil
}

func connect(path, mode, journal string) (*sql.DB, error) {
	options := url.Values{
		"mode":          {mode},
		"_busy_timeout": {"5000"},
		"_foreign_keys": {"on"},
		// What was acknowledged survives a power cut.
		"_synchronous": {"FULL"},
		"_txlock":      {"immediate"},
	}
	if journal != "" {
		options.Set("_journal_mode", journal)
	}
	return sql.Open("sqlite", "file:"+(&url.URL{Path: path}).EscapedPath()+"?"+options.Encode())
}

func protect(path string) error {
	// A directory given by mistake would become unusable.
	if err := regular(path); err != nil {
		return err
	}
	return os.Chmod(path, 0o600)
}

func regular(path string) error {
	info, err := os.Stat(path)
	if err == nil && !info.Mode().IsRegular() {
		err = fmt.Errorf("%s is not a file", path)
	}
	return err
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) migrate() error {
	return s.write(func(tx *sql.Tx) error {
		version, err := schema(tx)
		if err != nil {
			return err
		}
		for _, migration := range migrations[version:] {
			if _, err := tx.Exec(migration); err != nil {
				return err
			}
		}
		_, err = tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", len(migrations)))
		return err
	})
}

func schema(db interface{ QueryRow(string, ...any) *sql.Row }) (version int, err error) {
	err = db.QueryRow("PRAGMA user_version").Scan(&version)
	if err == nil && version > len(migrations) {
		err = fmt.Errorf("written by a newer neod (schema %d, this one knows %d)", version, len(migrations))
	}
	return version, err
}

// write runs do in one transaction. Only one runs at a time, across all processes.
func (s *Store) write(do func(*sql.Tx) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := do(tx); err != nil {
		return err
	}
	return tx.Commit()
}
