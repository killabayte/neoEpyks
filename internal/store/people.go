package store

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// InviteLifetime is how long an unused link works.
const InviteLifetime = 7 * 24 * time.Hour

var (
	ErrInvite    = errors.New("the invitation is unknown, used or expired")
	ErrName      = errors.New("a name has 1 to 40 characters")
	ErrNoSession = errors.New("nobody is signed in")
	ErrNoAccount = errors.New("there is no such account")
	ErrNoDevice  = errors.New("there is no such device, or it is revoked already")
)

type Person struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Device struct {
	ID      string
	Joined  time.Time
	Revoked bool
}

// Invite returns the secret of a link that lets one browser in. With an account the browser becomes a further
// device of that person, without one it brings a new person whose home is the given domain.
func (s *Store) Invite(home, account string) (string, error) {
	token := rand.Text()
	err := s.write(func(tx *sql.Tx) error {
		if account != "" {
			switch err := tx.QueryRow("SELECT home FROM accounts WHERE id = ?", account).Scan(&home); {
			case errors.Is(err, sql.ErrNoRows):
				return ErrNoAccount
			case err != nil:
				return err
			}
		}
		_, err := tx.Exec("INSERT INTO invites (token_hash, home, account_id, expires_at) VALUES (?, ?, NULLIF(?, ''), ?)",
			hash(token), home, account, time.Now().Add(InviteLifetime).Unix())
		return err
	})
	return token, err
}

// Join uses an invitation for the browser that holds the session secret. The answer can get lost on the way, so the
// same browser may repeat the request. Nothing brings back a device that was revoked.
func (s *Store) Join(token, session, name string) error {
	return s.write(func(tx *sql.Tx) error {
		var home string
		var account, device sql.NullString
		var expires int64
		err := tx.QueryRow("SELECT home, account_id, expires_at, device_id FROM invites WHERE token_hash = ?", hash(token)).
			Scan(&home, &account, &expires, &device)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrInvite
		} else if err != nil {
			return err
		}
		now := time.Now().Unix()
		if device.Valid {
			err := tx.QueryRow("SELECT id FROM devices WHERE id = ? AND session_hash = ? AND revoked_at IS NULL",
				device.String, hash(session)).Scan(&device.String)
			if errors.Is(err, sql.ErrNoRows) {
				return ErrInvite
			}
			return err
		}
		if expires <= now {
			return ErrInvite
		}

		if !account.Valid {
			name = strings.TrimSpace(name)
			if length := utf8.RuneCountInString(name); !utf8.ValidString(name) || length < 1 || length > 40 ||
				strings.ContainsFunc(name, unicode.IsControl) {
				return ErrName
			}
			account.String = rand.Text()
			if _, err := tx.Exec("INSERT INTO accounts (id, home, name, created_at) VALUES (?, ?, ?, ?)",
				account.String, home, name, now); err != nil {
				return err
			}
		}
		device.String = rand.Text()
		if _, err := tx.Exec("INSERT INTO devices (id, account_id, session_hash, created_at) VALUES (?, ?, ?, ?)",
			device.String, account.String, hash(session), now); err != nil {
			return err
		}
		_, err = tx.Exec("UPDATE invites SET device_id = ? WHERE token_hash = ?", device.String, hash(token))
		return err
	})
}

// Who returns the person behind a session secret.
func (s *Store) Who(session string) (Person, error) {
	var p Person
	err := s.db.QueryRow(`SELECT a.id, a.name FROM devices d JOIN accounts a ON a.id = d.account_id
		WHERE d.session_hash = ? AND d.revoked_at IS NULL`, hash(session)).Scan(&p.ID, &p.Name)
	if errors.Is(err, sql.ErrNoRows) {
		return p, ErrNoSession
	}
	return p, err
}

// Others returns everybody but one person, as long as they can still come in with some device.
func (s *Store) Others(account string) ([]Person, error) {
	rows, err := s.db.Query(`SELECT id, name FROM accounts a WHERE id != ?
		AND EXISTS (SELECT 1 FROM devices WHERE account_id = a.id AND revoked_at IS NULL)
		ORDER BY created_at, id`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	people := []Person{}
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.ID, &p.Name); err != nil {
			return nil, err
		}
		people = append(people, p)
	}
	return people, rows.Err()
}

// EachDevice calls show for every device that ever joined, person by person.
func (s *Store) EachDevice(show func(Person, Device)) error {
	rows, err := s.db.Query(`SELECT a.id, a.name, d.id, d.created_at, d.revoked_at IS NOT NULL
		FROM accounts a JOIN devices d ON d.account_id = a.id ORDER BY a.created_at, a.id, d.created_at, d.id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var p Person
		var d Device
		var joined int64
		if err := rows.Scan(&p.ID, &p.Name, &d.ID, &joined, &d.Revoked); err != nil {
			return err
		}
		d.Joined = time.Unix(joined, 0)
		show(p, d)
	}
	return rows.Err()
}

// Revoke ends the session of one device for good.
func (s *Store) Revoke(device string) error {
	result, err := s.db.Exec("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", time.Now().Unix(), device)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return errors.Join(err, ErrNoDevice)
	}
	return nil
}

// The secrets are random and long, so a plain hash is enough to make a stolen file useless for signing in.
func hash(secret string) []byte {
	sum := sha256.Sum256([]byte(secret))
	return sum[:]
}
