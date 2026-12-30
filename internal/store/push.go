package store

import (
	"database/sql"
	"errors"
)

// PushKeys sign what a household sends to a push service, as the browser gets them: base64url.
type PushKeys struct{ Public, Private string }

// Push is where a device wants to hear of calls while its page is closed.
type Push struct{ Device, Endpoint, P256dh, Auth, Language string }

// PushKeys returns the pair of this household, and draws it the first time. Another one would make every browser deaf.
func (s *Store) PushKeys(draw func() (PushKeys, error)) (keys PushKeys, err error) {
	err = s.write(func(tx *sql.Tx) error {
		err := tx.QueryRow("SELECT public, private FROM push_keys").Scan(&keys.Public, &keys.Private)
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if keys, err = draw(); err != nil {
			return err
		}
		_, err = tx.Exec("INSERT INTO push_keys (public, private) VALUES (?, ?)", keys.Public, keys.Private)
		return err
	})
	return keys, err
}

// Subscribe keeps the one address of a device. A browser has the same one for everybody who uses it, so it belongs to whoever
// is signed in there now. That the other keys are the same proves that this is the same browser. kept: only if the
// device has this address already.
func (s *Store) Subscribe(p Push, kept bool) error {
	return s.write(func(tx *sql.Tx) error {
		// Somebody may have revoked the device since the request came in.
		err := tx.QueryRow("SELECT id FROM devices WHERE id = ? AND revoked_at IS NULL", p.Device).Scan(&p.Device)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNoDevice
		} else if err != nil {
			return err
		}
		var known bool
		if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM pushes WHERE device_id = ? AND endpoint = ?)", p.Device, p.Endpoint).Scan(&known); err != nil {
			return err
		} else if kept && !known {
			return ErrConflict
		}
		if _, err := tx.Exec("DELETE FROM pushes WHERE device_id = ? OR endpoint = ? AND p256dh = ? AND auth = ?",
			p.Device, p.Endpoint, p.P256dh, p.Auth); err != nil {
			return err
		}
		result, err := tx.Exec(`INSERT INTO pushes (device_id, endpoint, p256dh, auth, language) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT (endpoint) DO NOTHING`, p.Device, p.Endpoint, p.P256dh, p.Auth, p.Language)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return errors.Join(err, ErrConflict) // and the old address of the device stays
		}
		return nil
	})
}

// Unsubscribe forgets the address of a device.
func (s *Store) Unsubscribe(device string) error {
	_, err := s.db.Exec("DELETE FROM pushes WHERE device_id = ?", device)
	return err
}

// Forget removes an address that does not work any more. The device may have a new one by now, which stays.
func (s *Store) Forget(p Push) error {
	_, err := s.db.Exec("DELETE FROM pushes WHERE device_id = ? AND endpoint = ?", p.Device, p.Endpoint)
	return err
}

// Pushes returns where the devices of a person want to hear of calls.
func (s *Store) Pushes(account string) (all []Push, err error) {
	rows, err := s.db.Query(`SELECT p.device_id, p.endpoint, p.p256dh, p.auth, p.language
		FROM pushes p JOIN devices d ON d.id = p.device_id WHERE d.account_id = ? AND d.revoked_at IS NULL`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p Push
		if err := rows.Scan(&p.Device, &p.Endpoint, &p.P256dh, &p.Auth, &p.Language); err != nil {
			return nil, err
		}
		all = append(all, p)
	}
	return all, rows.Err()
}
