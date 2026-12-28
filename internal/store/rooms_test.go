package store

import (
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
)

func joined(t *testing.T, s *Store, name, account string) Session {
	t.Helper()
	session := name + account
	if err := s.Join(invited(t, s, account), session, name); err != nil {
		t.Fatal(err)
	}
	who, err := s.Who(session)
	if err != nil {
		t.Fatal(err)
	}
	return who
}

func direct(t *testing.T, s *Store, a, b Session) string {
	t.Helper()
	room, err := s.Direct(a.ID, b.ID)
	if err != nil {
		t.Fatal(err)
	}
	return room
}

func text(id int, text string) Message {
	return Message{ID: fmt.Sprintf("%032x", id), Version: 1, Payload: `{"text":"` + text + `"}`}
}

func TestAMessageWaitsForSomebodyWhoIsOffline(t *testing.T) {
	s, path := household(t)
	anna, peter := joined(t, s, "Anna", ""), joined(t, s, "Peter", "")
	room := direct(t, s, anna, peter)
	if again := direct(t, s, peter, anna); again != room {
		t.Fatalf("two conversations: %s, %s", room, again)
	}
	sent, concerns, err := s.Send(room, anna, text(1, "Hello"))
	if len(concerns) != 2 || !slices.Contains(concerns, anna.ID) || !slices.Contains(concerns, peter.ID) {
		t.Errorf("a message concerns %v", concerns)
	}
	if err != nil || sent.Seq != 1 {
		t.Fatalf("Send = %+v, %v", sent, err)
	}
	s.Close()

	s, err = Open(path) // the server was restarted
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if again, concerns, err := s.Send(room, anna, text(1, "Hello")); err != nil || again != sent || len(concerns) > 0 {
		t.Errorf("repeated message: %+v, %v, want %+v", again, err, sent)
	}
	if events, err := s.Events(room, peter.ID, -1); err != nil || !reflect.DeepEqual(events, []Event{sent}) {
		t.Errorf("Peter reads %+v, %v", events, err)
	}
}

func TestOneMessageIDHasOneMeaning(t *testing.T) {
	s, _ := household(t)
	anna, peter, maria := joined(t, s, "Anna", ""), joined(t, s, "Peter", ""), joined(t, s, "Maria", "")
	room, elsewhere := direct(t, s, anna, peter), direct(t, s, anna, maria)
	if _, _, err := s.Send(room, anna, text(1, "Hello")); err != nil {
		t.Fatal(err)
	}
	newer := text(1, "Hello")
	newer.Version = 2
	for what, send := range map[string]func() (Event, []string, error){
		"text":    func() (Event, []string, error) { return s.Send(room, anna, text(1, "Goodbye")) },
		"version": func() (Event, []string, error) { return s.Send(room, anna, newer) },
		"room":    func() (Event, []string, error) { return s.Send(elsewhere, anna, text(1, "Hello")) },
	} {
		if _, _, err := send(); !errors.Is(err, ErrConflict) {
			t.Errorf("another %s under the same ID: %v", what, err)
		}
	}
	if e, _, err := s.Send(room, peter, text(1, "Hi")); err != nil || e.Seq != 2 {
		t.Errorf("the same ID from another device: %+v, %v", e, err)
	}
}

func TestAThirdPersonStaysOutside(t *testing.T) {
	s, _ := household(t)
	anna, peter, eve := joined(t, s, "Anna", ""), joined(t, s, "Peter", ""), joined(t, s, "Eve", "")
	room := direct(t, s, anna, peter)
	if _, _, err := s.Send(room, anna, text(1, "Hello")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Events(room, eve.ID, -1); !errors.Is(err, ErrNoRoom) {
		t.Errorf("Eve reads: %v", err)
	}
	if _, _, err := s.Send(room, eve, text(2, "Hello")); !errors.Is(err, ErrNoRoom) {
		t.Errorf("Eve writes: %v", err)
	}
	if _, err := s.See(room, eve.ID, 1); !errors.Is(err, ErrNoRoom) {
		t.Errorf("Eve marks: %v", err)
	}
	for _, c := range contacts(t, s, eve) {
		if c.Room != "" || c.Unread != 0 {
			t.Errorf("Eve learns of a conversation: %+v", c)
		}
	}
	if _, err := s.Direct(anna.ID, anna.ID); !errors.Is(err, ErrNoAccount) {
		t.Errorf("a conversation with oneself: %v", err)
	}
	if _, err := s.Direct(anna.ID, "nobody"); !errors.Is(err, ErrNoAccount) {
		t.Errorf("a conversation with nobody: %v", err)
	}
}

func TestTheOrderHasNoGaps(t *testing.T) {
	s, path := household(t)
	anna, peter := joined(t, s, "Anna", ""), joined(t, s, "Peter", "")
	room := direct(t, s, anna, peter)
	other, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	const each = PageSize
	var both sync.WaitGroup
	for store, who := range map[*Store]Session{s: anna, other: peter} {
		both.Go(func() {
			for i := range each {
				if _, _, err := store.Send(room, who, text(i, "Hello")); err != nil {
					t.Error(err)
				}
			}
		})
	}
	both.Wait()

	read := func(after int64) (seqs []int64) {
		events, err := s.Events(room, anna.ID, after)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range events {
			seqs = append(seqs, e.Seq)
		}
		return
	}
	span := func(from, to int64) (seqs []int64) {
		for ; from <= to; from++ {
			seqs = append(seqs, from)
		}
		return
	}
	for after, want := range map[int64][]int64{
		-1: span(each+1, 2*each), 0: span(1, each), 50: span(51, 150), 2*each - 1: {2 * each}, 2 * each: nil,
	} {
		if got := read(after); !reflect.DeepEqual(got, want) {
			t.Errorf("after %d: %v", after, got)
		}
	}
}

func contacts(t *testing.T, s *Store, who Session) []Contact {
	t.Helper()
	contacts, err := s.Contacts(who.ID)
	if err != nil {
		t.Fatal(err)
	}
	return contacts
}

func TestContacts(t *testing.T) {
	s, _ := household(t)
	anna, _ := joined(t, s, "Anna", ""), joined(t, s, "Peter", "")
	maria, oleg := joined(t, s, "Maria", ""), joined(t, s, "Oleg", "")
	phone := joined(t, s, "", anna.ID)
	// They all joined within one second.
	if _, err := s.db.Exec("UPDATE accounts SET created_at = created_at + rowid"); err != nil {
		t.Fatal(err)
	}
	room := direct(t, s, anna, maria)
	direct(t, s, anna, oleg) // opened, but nobody wrote
	show := func(who Session) string {
		var list []string
		for _, c := range contacts(t, s, who) {
			list = append(list, fmt.Sprint(c.Name, " ", c.Unread))
		}
		return strings.Join(list, ", ")
	}
	send := func(from Session, id int) {
		if _, _, err := s.Send(room, from, text(id, "Hello")); err != nil {
			t.Fatal(err)
		}
	}
	send(anna, 1)
	send(maria, 2)
	send(maria, 3)
	if got, want := show(anna), "Maria 2, Peter 0, Oleg 0"; got != want {
		t.Errorf("Anna sees %q, want %q", got, want)
	}
	// What she wrote on her other device is not news to her.
	send(phone, 4)
	if got := show(anna); !strings.HasPrefix(got, "Maria 2") {
		t.Errorf("Anna sees %q", got)
	}
	for _, step := range []struct {
		seq     int64
		further bool
	}{{3, true}, {3, false}, {1, false}} {
		if further, err := s.See(room, anna.ID, step.seq); err != nil || further != step.further {
			t.Errorf("See(%d) = %v, %v", step.seq, further, err)
		}
	}
	if got := show(phone); !strings.HasPrefix(got, "Maria 0") {
		t.Errorf("read on one device, the other shows %q", got)
	}
	if _, err := s.See(room, anna.ID, 5); !errors.Is(err, ErrNoRoom) {
		t.Errorf("a message from the future was seen: %v", err)
	}
	if got := show(maria); !strings.HasPrefix(got, "Anna 2") {
		t.Errorf("Maria sees %q", got)
	}

	// Somebody without a browser disappears, unless there is a conversation.
	if err := errors.Join(s.Revoke(maria.Device), s.Revoke(oleg.Device)); err != nil {
		t.Fatal(err)
	}
	if got, want := show(anna), "Maria 0, Peter 0"; got != want {
		t.Errorf("Anna sees %q, want %q", got, want)
	}
}

func TestAnOlderFileIsBroughtUpToDate(t *testing.T) {
	all := migrations
	defer func() { migrations = all }()
	path := filepath.Join(t.TempDir(), "old.db")
	migrations = all[:1]
	old, err := Create(path)
	if err != nil {
		t.Fatal(err)
	}
	anna, peter := joined(t, old, "Anna", ""), joined(t, old, "Peter", "")
	old.Close()

	migrations = all
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if who, err := s.Who("Anna"); err != nil || who != anna {
		t.Errorf("Anna is %+v, %v", who, err)
	}
	room := direct(t, s, anna, peter)
	if _, _, err := s.Send(room, anna, text(1, "Hello")); err != nil {
		t.Error(err)
	}
	if err := s.Record(room, anna, "call", "ended", 75); err != nil {
		t.Error(err)
	}
	events, err := s.Events(room, peter.ID, -1)
	if err != nil || len(events) != 2 || events[0].Call != "" || events[1].Seq != 2 || events[1].From != anna.ID ||
		events[1].Call != "ended" || events[1].Seconds != 75 {
		t.Errorf("Peter reads %+v, %v", events, err)
	}
}
