package server

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/killabayte/neoEpyks/internal/store"
)

func TestGroup(t *testing.T) {
	hurry(t, pace{alive: 50 * time.Millisecond, pong: time.Second, ring: time.Hour, miss: time.Hour, check: time.Hour})
	h := newHousehold(t, "a1", "b2", "c3", "e4")
	pages := map[string]*websocket.Conn{}
	for name := range h.who {
		pages[name] = h.open(name, pageOf(name))
	}
	// news tells who had to ask again, once every line has only been alive for a while.
	news := func() (who string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
		defer cancel()
		for _, name := range []string{"a1", "b2", "c3", "e4"} {
			changed := false
			for start := time.Now(); ; {
				_, word, err := pages[name].Read(ctx)
				if err != nil {
					t.Fatal(err)
				}
				if string(word) == "changed" {
					changed = true
				} else if time.Since(start) > usual.alive {
					break
				}
			}
			if changed {
				who += name + " "
			}
		}
		return who
	}
	groups := func(name string) string {
		var home struct{ People []store.Contact }
		h.ask(name, "GET", "/api/home", nil, &home)
		var list []string
		for _, c := range home.People {
			if c.Members != nil {
				list = append(list, fmt.Sprint(c.ID[:2], " ", c.Name, " ", len(c.Members), " ", c.Unread))
			}
		}
		return strings.Join(list, ", ")
	}
	id := strings.Repeat("0f", 16)
	begin := func(name, id, title string, others ...string) int {
		people := []string{}
		for _, other := range others {
			people = append(people, h.who[other].ID)
		}
		return h.ask(name, "POST", "/api/rooms", map[string]any{"id": id, "name": title, "people": people}, nil)
	}
	news()

	for range 2 { // the answer got lost
		if got := begin("a1", id, "Family", "b2", "c3"); got != http.StatusOK {
			t.Fatalf("a group: %d", got)
		}
	}
	if got, want := news(), "a1 b2 c3 "; got != want {
		t.Errorf("a new group is news for %q, want %q", got, want)
	}
	for what, c := range map[string]struct{ got, want int }{
		"a weak ID":        {begin("a1", "short", "", "b2", "c3"), http.StatusBadRequest},
		"a pair":           {begin("a1", strings.Repeat("1f", 16), "", "b2"), http.StatusUnprocessableEntity},
		"a long name":      {begin("a1", strings.Repeat("1f", 16), strings.Repeat("a", 41), "b2", "c3"), http.StatusUnprocessableEntity},
		"somebody else's":  {begin("e4", id, "Family", "b2", "c3"), http.StatusConflict},
		"changed":          {begin("a1", id, "Family", "b2", "c3", "e4"), http.StatusConflict},
		"history, outside": {h.ask("e4", "GET", "/api/rooms/"+id+"/events", nil, nil), http.StatusNotFound},
		"seen, outside":    {h.ask("e4", "POST", "/api/rooms/"+id+"/seen", map[string]any{"seq": 0}, nil), http.StatusNotFound},
		"write, outside": {h.ask("e4", "POST", "/api/rooms/"+id+"/events",
			map[string]any{"id": strings.Repeat("2f", 16), "version": 1, "payload": "{}"}, nil), http.StatusNotFound},
	} {
		if c.got != c.want {
			t.Errorf("%s: %d, want %d", what, c.got, c.want)
		}
	}
	if got := news(); got != "" {
		t.Errorf("what was refused is news for %q", got)
	}

	if got := h.ask("b2", "POST", "/api/rooms/"+id+"/events",
		map[string]any{"id": strings.Repeat("2f", 16), "version": 1, "payload": "{}"}, nil); got != http.StatusOK {
		t.Fatalf("a message: %d", got)
	}
	if got, want := news(), "a1 b2 c3 "; got != want {
		t.Errorf("a message is news for %q, want %q", got, want)
	}
	for name, want := range map[string]string{"a1": "0f Family 3 1", "b2": "0f Family 3 0", "c3": "0f Family 3 1", "e4": ""} {
		if got := groups(name); got != want {
			t.Errorf("%s sees %q, want %q", name, got, want)
		}
	}
}
