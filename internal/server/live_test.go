package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/store"
)

func TestLive(t *testing.T) {
	hurry(t, pace{alive: 50 * time.Millisecond, pong: time.Second, ring: time.Hour, miss: time.Hour, check: time.Hour})
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()

	path := filepath.Join(t.TempDir(), "test.db")
	household, err := store.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer household.Close()
	target, _ := url.Parse("http://127.0.0.1:1")
	neod := httptest.NewServer(New(fstest.MapFS{}, household, target, media.Keys{Key: "key", Secret: "secret"}, &push.Sender{}))
	defer neod.Close()
	join := func(name, account string) store.Session {
		invitation, _ := household.Invite("example.org", account)
		secret := strings.Repeat(name, 32)
		response, err := http.Post(neod.URL+"/api/join", "", strings.NewReader(
			`{"invite":"`+invitation+`","session":"`+secret+`","name":"`+name+`"}`))
		if err != nil || response.StatusCode != http.StatusNoContent {
			t.Fatal(response, err)
		}
		who, _ := household.Who(secret)
		return who
	}
	cookie := func(name string) string { return sessionCookie + "=" + strings.Repeat(name, 32) }
	open := func(name, device, origin string) (*websocket.Conn, *http.Response, error) {
		return websocket.Dial(ctx, neod.URL+"/api/ws?device="+device, &websocket.DialOptions{
			HTTPHeader: http.Header{"Cookie": {cookie(name)}, "Origin": {origin}},
		})
	}
	// news counts how often a page is told to ask again, until the line has only been alive for a while.
	news := func(page *websocket.Conn) (count int) {
		t.Helper()
		for start := time.Now(); ; {
			_, word, err := page.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if string(word) == "changed" {
				count++
			} else if time.Since(start) > usual.alive {
				return count
			}
		}
	}
	post := func(name string, who store.Session, path, body string) {
		t.Helper()
		r, _ := http.NewRequest("POST", neod.URL+path, strings.NewReader(body))
		r.Header = http.Header{"Cookie": {cookie(name)}, "Device": {who.Device}}
		if response, err := http.DefaultClient.Do(r); err != nil || response.StatusCode != http.StatusOK {
			t.Fatal(response, err)
		}
	}

	anna, peter, eve := join("a1", ""), join("b2", ""), join("e3", "")
	phone := join("c4", anna.ID)
	for what, try := range map[string]struct {
		name, device, origin string
		want                 int
	}{
		"another website":    {"a1", anna.Device, "https://example.com", http.StatusForbidden},
		"another device":     {"a1", peter.Device, neod.URL, http.StatusGone},
		"nobody's session":   {"ff", anna.Device, neod.URL, http.StatusGone},
		"no device is named": {"a1", "", neod.URL, http.StatusGone},
	} {
		if _, response, err := open(try.name, try.device, try.origin); err == nil || response.StatusCode != try.want {
			t.Errorf("%s: %v, %v", what, response, err)
		}
	}
	pages := map[string]*websocket.Conn{}
	for name, who := range map[string]store.Session{"a1": anna, "b2": peter, "e3": eve, "c4": phone} {
		page, _, err := open(name, who.Device, neod.URL)
		if err != nil {
			t.Fatal(err)
		}
		defer page.CloseNow()
		pages[name] = page
	}
	expect := func(what string, want map[string]int) {
		t.Helper()
		for name, page := range pages {
			if got := news(page); (got > 0) != (want[name] > 0) {
				t.Errorf("%s: %s was told %d times", what, name, got)
			}
		}
	}
	expect("connecting", map[string]int{"a1": 1, "b2": 1, "e3": 1, "c4": 1})
	expect("nothing", nil)

	room, _ := household.Direct(anna.ID, peter.ID)
	post("a1", anna, "/api/rooms/"+room+"/events", `{"id":"`+strings.Repeat("0a", 16)+`","version":1,"payload":"x"}`)
	expect("a message", map[string]int{"a1": 1, "b2": 1, "c4": 1})
	// Otherwise a page that hears no answers would answer every announcement with the message.
	post("a1", anna, "/api/rooms/"+room+"/events", `{"id":"`+strings.Repeat("0a", 16)+`","version":1,"payload":"x"}`)
	expect("the same message again", nil)
	post("b2", peter, "/api/rooms/"+room+"/seen", `{"seq":1}`)
	expect("read", map[string]int{"b2": 1})
	post("b2", peter, "/api/rooms/"+room+"/seen", `{"seq":1}`)
	expect("read again", nil)
	join("d5", "")
	expect("somebody new", map[string]int{"a1": 1, "b2": 1, "e3": 1, "c4": 1})

	// The command runs in another process.
	command, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer command.Close()
	if err := command.Revoke(phone.Device); err != nil {
		t.Fatal(err)
	}
	for err == nil {
		_, _, err = pages["c4"].Read(ctx)
	}
	if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Errorf("a revoked device: %v", err)
	}
}

func TestASlowPageHoldsUpNobody(t *testing.T) {
	h := &hub{pages: map[chan struct{}]page{}}
	changed, leave := h.enter(page{account: "anna"})
	for range 100 {
		h.tell(func(string) bool { return true })
	}
	if len(changed) != 1 {
		t.Errorf("%d announcements wait", len(changed))
	}
	if leave(); len(h.pages) != 0 {
		t.Error("a closed page stays in the hub")
	}
}
