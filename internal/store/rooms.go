package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// PageSize is the most events that one call of Events returns.
const PageSize = 100

var (
	ErrNoRoom   = errors.New("there is no such conversation for this person")
	ErrConflict = errors.New("the ID was used for something else")
	ErrMembers  = errors.New("a group has 3 to 15 different people")
)

// MaxGroup is the most people in one conversation.
const MaxGroup = 15

// Contact is somebody else, or a group, as one person sees them. Whoever has members is a group, and its ID is that of
// its room. It looks different from every account: a browser draws the one, the server the other.
type Contact struct {
	Person
	Room    string   `json:"room,omitempty"` // the direct conversation, if there is one
	Unread  int      `json:"unread"`
	Members []Person `json:"members,omitempty"` // everybody, also the one who asks
}

// Message is what a device sends. Nobody but the clients looks into the payload.
type Message struct {
	ID      string `json:"id"` // chosen by the device, so that it can repeat a request whose answer was lost
	Version int    `json:"version"`
	Payload string `json:"payload"`
}

// Event is a message in its place in the conversation.
type Event struct {
	Seq int64 `json:"seq"` // 1, 2, 3 and so on without gaps
	Message
	From string `json:"from"` // account
	At   int64  `json:"at"`   // milliseconds since 1970
	// A call from that account, and how long it lasted. The server writes it, and there is no payload.
	Call    string `json:"call,omitempty"`
	Seconds int    `json:"seconds,omitempty"`
}

// Contacts returns everybody that a person can write to or has a conversation with, and their groups, the latest
// conversation first. A new group counts as one.
func (s *Store) Contacts(account string) ([]Contact, error) {
	rows, err := s.db.Query(`
		WITH mine AS (
			SELECT r.id, r.pair, r.name, r.created_at,
				(SELECT committed_at FROM events WHERE room_id = r.id ORDER BY seq DESC LIMIT 1) AS latest,
				(SELECT COUNT(*) FROM events e JOIN devices d ON d.id = e.sender_device_id
					WHERE e.room_id = r.id AND e.seq > m.seen_seq AND d.account_id != ?1
						AND (e.call IS NULL OR r.pair IS NOT NULL AND e.call NOT IN ('ended', 'declined'))) AS unread
			FROM members m JOIN rooms r ON r.id = m.room_id WHERE m.account_id = ?1)
		SELECT a.id, a.name, COALESCE(r.id, ''), COALESCE(r.unread, 0), 'null', r.latest AS latest, a.created_at AS since
		FROM accounts a LEFT JOIN mine r ON r.pair = min(a.id, ?1) || ' ' || max(a.id, ?1)
		WHERE a.id != ?1 AND (r.latest IS NOT NULL
			OR EXISTS (SELECT 1 FROM devices WHERE account_id = a.id AND revoked_at IS NULL))
		UNION ALL
		SELECT r.id, r.name, r.id, r.unread,
			(SELECT json_group_array(json_object('id', a.id, 'name', a.name) ORDER BY a.created_at, a.id)
				FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.room_id = r.id),
			COALESCE(r.latest, r.created_at), r.created_at
		FROM mine r WHERE r.pair IS NULL
		ORDER BY latest DESC NULLS LAST, since, 1`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	contacts := []Contact{}
	for rows.Next() {
		var c Contact
		var members []byte
		var latest, since sql.NullInt64 // only for the order
		if err := rows.Scan(&c.ID, &c.Name, &c.Room, &c.Unread, &members, &latest, &since); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(members, &c.Members); err != nil {
			return nil, err
		}
		contacts = append(contacts, c)
	}
	return contacts, rows.Err()
}

// Direct returns the one conversation of two people and starts it on first use.
func (s *Store) Direct(account, other string) (string, error) {
	if account == other {
		return "", ErrNoAccount
	}
	pair := min(account, other) + " " + max(account, other)
	var room string
	err := s.write(func(tx *sql.Tx) error {
		err := tx.QueryRow("SELECT id FROM rooms WHERE pair = ?", pair).Scan(&room)
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		var home string
		if err := tx.QueryRow("SELECT home FROM accounts WHERE id = ?", other).Scan(&home); errors.Is(err, sql.ErrNoRows) {
			return ErrNoAccount
		} else if err != nil {
			return err
		}
		room = rand.Text()
		if _, err := tx.Exec("INSERT INTO rooms (id, home, pair, created_at) VALUES (?, ?, ?, ?)",
			room, home, pair, time.Now().Unix()); err != nil {
			return err
		}
		_, err = tx.Exec("INSERT INTO members (room_id, account_id) VALUES (?1, ?2), (?1, ?3)", room, account, other)
		return err
	})
	return room, err
}

// Group starts a conversation of several people under the ID that the browser of its creator drew. The same request again
// changes nothing. members are all its accounts.
func (s *Store) Group(room, creator, name string, others []string) (members []string, err error) {
	if name = strings.TrimSpace(name); name != "" && !validName(name) {
		return nil, ErrName
	}
	members = append([]string{creator}, others...)
	slices.Sort(members)
	if len(members) < 3 || len(members) > MaxGroup || len(slices.Compact(members)) < len(members) {
		return nil, ErrMembers
	}
	err = s.write(func(tx *sql.Tx) error {
		var by, before, with string
		err := tx.QueryRow(`SELECT COALESCE(created_by, ''), COALESCE(name, ''),
			(SELECT group_concat(account_id, ' ' ORDER BY account_id) FROM members WHERE room_id = id)
			FROM rooms WHERE id = ?`, room).Scan(&by, &before, &with)
		if err == nil {
			if by != creator || before != name || !slices.Equal(strings.Fields(with), members) {
				return ErrConflict
			}
			return nil
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO rooms (id, home, name, created_by, created_at)
			SELECT ?, home, ?, id, ? FROM accounts WHERE id = ?`, room, name, time.Now().UnixMilli(), creator); err != nil {
			return err
		}
		for _, account := range members {
			result, err := tx.Exec("INSERT INTO members (room_id, account_id) SELECT ?, id FROM accounts WHERE id = ?", room, account)
			if err != nil {
				return err
			}
			if n, err := result.RowsAffected(); err != nil || n == 0 {
				return errors.Join(err, ErrNoAccount)
			}
		}
		return nil
	})
	return members, err
}

// Members returns the name of a group and its accounts for somebody in it.
func (s *Store) Members(room, account string) (name string, members []string, err error) {
	var all string
	err = s.db.QueryRow(`SELECT r.name, (SELECT group_concat(a.id, ' ' ORDER BY a.created_at, a.id) FROM members m JOIN accounts a ON a.id = m.account_id
		WHERE m.room_id = r.id) FROM rooms r WHERE r.id = ? AND r.pair IS NULL`, room).Scan(&name, &all)
	if members = strings.Fields(all); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", nil, err
	} else if !slices.Contains(members, account) {
		return "", nil, ErrNoRoom
	}
	return name, members, nil
}

// Send appends a message to a conversation. When it returns without an error, the message is on the disk. The same
// message again returns the first event and appends nothing. concerns are the accounts for which there is news now.
func (s *Store) Send(room string, from Session, m Message) (e Event, concerns []string, err error) {
	e = Event{Message: m, From: from.ID}
	var members string
	err = s.write(func(tx *sql.Tx) error {
		if err := member(tx, room, from.ID); err != nil {
			return err
		}
		var before Message
		var in string
		err := tx.QueryRow(`SELECT room_id, version, payload, seq, committed_at FROM events
			WHERE sender_device_id = ? AND message_id = ?`, from.Device, m.ID).
			Scan(&in, &before.Version, &before.Payload, &e.Seq, &e.At)
		if err == nil {
			if before.ID = m.ID; in != room || before != m {
				return ErrConflict
			}
			return nil
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		e.At = time.Now().UnixMilli()
		if err := tx.QueryRow(`INSERT INTO events (room_id, seq, sender_device_id, message_id, version, payload, committed_at)
			SELECT ?1, COALESCE(MAX(seq), 0) + 1, ?2, ?3, ?4, ?5, ?6 FROM events WHERE room_id = ?1 RETURNING seq`,
			room, from.Device, m.ID, m.Version, m.Payload, e.At).Scan(&e.Seq); err != nil {
			return err
		}
		return tx.QueryRow("SELECT group_concat(account_id, ' ') FROM members WHERE room_id = ?", room).Scan(&members)
	})
	if err != nil {
		return Event{}, nil, err
	}
	return e, strings.Fields(members), nil
}

// Record appends what became of a call. Nobody has to be told of one that ended or that they declined themselves, so
// these two do not count as unread. In a group none does: the line does not say who was in the call.
func (s *Store) Record(room string, caller Session, id, call string, seconds int) error {
	return s.write(func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO events (room_id, seq, sender_device_id, message_id, version, payload, committed_at, call, seconds)
			SELECT ?1, COALESCE(MAX(seq), 0) + 1, ?2, ?3, 0, '', ?4, ?5, ?6 FROM events WHERE room_id = ?1`,
			room, caller.Device, id, time.Now().UnixMilli(), call, seconds)
		return err
	})
}

// Events returns a page of a conversation in its order: what follows the given place, or the end if that is negative.
func (s *Store) Events(room, account string, after int64) ([]Event, error) {
	if err := member(s.db, room, account); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(`SELECT e.seq, e.message_id, d.account_id, e.version, e.payload, e.committed_at, COALESCE(e.call, ''), COALESCE(e.seconds, 0)
		FROM events e JOIN devices d ON d.id = e.sender_device_id
		WHERE e.room_id = ?1 AND e.seq > IIF(?2 >= 0, ?2, (SELECT MAX(seq) FROM events WHERE room_id = ?1) - ?3)
		ORDER BY e.seq LIMIT ?3`, room, after, PageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := []Event{}
	for rows.Next() {
		var e Event
		if err := rows.Scan(&e.Seq, &e.ID, &e.From, &e.Version, &e.Payload, &e.At, &e.Call, &e.Seconds); err != nil {
			return nil, err
		}
		events = append(events, e)
	}
	return events, rows.Err()
}

// See remembers how far a person has read and tells whether that is further than before. It never goes back, and
// nobody else learns it.
func (s *Store) See(room, account string, seq int64) (further bool, err error) {
	err = s.write(func(tx *sql.Tx) error {
		var seen, last int64
		err := tx.QueryRow(`SELECT seen_seq, (SELECT COALESCE(MAX(seq), 0) FROM events WHERE room_id = ?1)
			FROM members WHERE room_id = ?1 AND account_id = ?2`, room, account).Scan(&seen, &last)
		if errors.Is(err, sql.ErrNoRows) || err == nil && seq > last {
			return ErrNoRoom
		} else if err != nil || seq <= seen {
			return err
		}
		further = true
		_, err = tx.Exec("UPDATE members SET seen_seq = ? WHERE room_id = ? AND account_id = ?", seq, room, account)
		return err
	})
	return further && err == nil, err
}

// member keeps everybody out who does not belong to a conversation. They cannot tell whether it exists.
func member(db interface{ QueryRow(string, ...any) *sql.Row }, room, account string) error {
	var one int
	err := db.QueryRow("SELECT 1 FROM members WHERE room_id = ? AND account_id = ?", room, account).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNoRoom
	}
	return err
}
