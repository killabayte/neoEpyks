package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/push/pushtest"
	"github.com/killabayte/neoEpyks/internal/store"
)

// household is a server with people who have one page open each. Names are two hexadecimal digits.
type household struct {
	t       *testing.T
	url     string
	store   *store.Store
	who     map[string]store.Session
	handler http.Handler
	sender  *push.Sender
	pushes  *pushtest.Service // of all the browsers
}

func newHousehold(t *testing.T, names ...string) *household {
	t.Helper()
	return newHouseholdAt(t, "http://127.0.0.1:1", names...)
}

func newHouseholdAt(t *testing.T, livekit string, names ...string) *household {
	t.Helper()
	people, err := store.Create(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { people.Close() })
	target, _ := url.Parse(livekit)
	pushes := pushtest.NewService(t)
	keys, err := people.PushKeys(push.NewKeys)
	if err != nil {
		t.Fatal(err)
	}
	pushes.Public = keys.Public
	sender := push.New(keys, "https://example.org", pushes.Transport())
	handler := New(fstest.MapFS{}, people, target, media.Keys{Key: "key", Secret: "secret"}, sender)
	neod := httptest.NewServer(handler)
	t.Cleanup(neod.Close)
	h := &household{t, neod.URL, people, map[string]store.Session{}, handler, sender, pushes}
	for _, name := range names {
		h.join(name, "")
	}
	return h
}

func (h *household) join(name, account string) {
	h.t.Helper()
	invitation, _ := h.store.Invite("example.org", account)
	if err := h.store.Join(invitation, strings.Repeat(name, 32), name); err != nil {
		h.t.Fatal(err)
	}
	h.who[name], _ = h.store.Who(strings.Repeat(name, 32))
}

func pageOf(name string) string { return strings.Repeat(name, 16) }

// ask sends a request from the page of a person, or from another page of theirs.
func (h *household) ask(name, method, path string, body map[string]any, answer any) int {
	h.t.Helper()
	if body != nil && body["page"] == nil {
		body["page"] = pageOf(name)
	}
	sent, _ := json.Marshal(body)
	r, _ := http.NewRequest(method, h.url+path, bytes.NewReader(sent))
	r.Header = http.Header{"Cookie": {sessionCookie + "=" + strings.Repeat(name, 32)}, "Device": {h.who[name].Device}}
	response, err := http.DefaultClient.Do(r)
	if err != nil {
		h.t.Error(err)
		return 0
	}
	defer response.Body.Close()
	if answer != nil {
		json.NewDecoder(response.Body).Decode(answer)
	}
	return response.StatusCode
}

func (h *household) call(name, other string) (*callView, int) {
	h.t.Helper()
	var view *callView
	code := h.ask(name, "POST", "/api/calls", map[string]any{"account": h.who[other].ID}, &view)
	return view, code
}

func (h *household) act(name, id, what string) int {
	h.t.Helper()
	return h.ask(name, "POST", "/api/calls/"+id+"/"+what, map[string]any{}, nil)
}

// grant is what lets the page of a person into LiveKit.
func (h *household) grant(name, id string) string {
	h.t.Helper()
	var in struct{ Grant string }
	if code := h.ask(name, "POST", "/api/calls/"+id+"/join", map[string]any{}, &in); code != 200 || in.Grant == "" {
		h.t.Fatalf("%s joins: %d", name, code)
	}
	return in.Grant
}

// last is what the page of a person learns about its last answered call.
func (h *household) last(name string) *lastCall {
	h.t.Helper()
	var home struct{ LastCall *lastCall }
	h.ask(name, "GET", "/api/home", nil, &home)
	return home.LastCall
}

func (h *household) current(name string) *callView {
	h.t.Helper()
	var home struct{ Call *callView }
	h.ask(name, "GET", "/api/home", nil, &home)
	return home.Call
}

// place is what the pages of a device know about the window that holds its call.
func (h *household) place(name string) string {
	h.t.Helper()
	if view := h.current(name); view != nil {
		return view.Place
	}
	return ""
}

// lines are the calls in the conversation of two people, and how many of them are news for each.
func (h *household) lines(one, two string) string {
	h.t.Helper()
	room, _ := h.store.Direct(h.who[one].ID, h.who[two].ID)
	events, _ := h.store.Events(room, h.who[one].ID, -1)
	var lines []string
	for _, event := range events {
		from := one
		if event.From == h.who[two].ID {
			from = two
		}
		lines = append(lines, from+" "+event.Call)
	}
	return fmt.Sprintf("%s %d %d", strings.Join(lines, " "), h.unread(one, two), h.unread(two, one))
}

func (h *household) unread(name, about string) int {
	contacts, _ := h.store.Contacts(h.who[name].ID)
	for _, contact := range contacts {
		if contact.ID == h.who[about].ID {
			return contact.Unread
		}
	}
	return -1
}

// open connects a page, usually the one of that name.
func (h *household) open(name, page string) *websocket.Conn {
	h.t.Helper()
	line, _, err := websocket.Dial(h.t.Context(), h.url+"/api/ws?device="+h.who[name].Device+"&page="+page, &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {sessionCookie + "=" + strings.Repeat(name, 32)}},
	})
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(func() { line.CloseNow() })
	return line
}

// listen answers the pings of the server.
func listen(line *websocket.Conn) *websocket.Conn {
	go func() {
		for err := error(nil); err == nil; {
			_, _, err = line.Read(context.Background())
		}
	}()
	return line
}

func eventually(t *testing.T, what string, true func() bool) {
	t.Helper()
	for start := time.Now(); !true(); time.Sleep(5 * time.Millisecond) {
		if time.Since(start) > 5*time.Second {
			t.Fatalf("never: %s", what)
		}
	}
}

func TestOutcomes(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "e3")
	h.join("c4", h.who["b2"].ID) // a second device of b2

	for _, step := range []struct {
		do   func(id string)
		want string // the lines, what is news for the caller and for the other
	}{
		{func(id string) { h.act("a1", id, "end") }, ` cancelled 0 1`},
		{func(id string) { h.act("c4", id, "end") }, ` declined 0 0`},
		{func(id string) { h.act("b2", id, "answer"); h.act("a1", id, "end") }, ` ended 0 0`},
		{func(id string) { h.act("b2", id, "answer"); h.act("b2", id, "end") }, ` ended 0 0`},
	} {
		view, code := h.call("a1", "b2")
		if code != 200 || view.Rings || view.Answered || view.Contact != h.who["b2"].ID {
			t.Fatalf("calling: %d, %+v", code, view)
		}
		for _, device := range []string{"b2", "c4"} {
			if seen := h.current(device); seen == nil || seen.ID != view.ID || !seen.Rings || seen.Contact != h.who["a1"].ID {
				t.Errorf("%s sees %+v", device, seen)
			}
		}
		if seen := h.current("e3"); seen != nil {
			t.Errorf("a stranger sees %+v", seen)
		}
		if code := h.act("e3", view.ID, "answer"); code != 404 {
			t.Errorf("a stranger answers: %d", code)
		}
		if h.act("e3", view.ID, "end"); h.current("a1") == nil {
			t.Error("a stranger ended the call")
		}
		if code := h.act("a1", view.ID, "answer"); code != 404 {
			t.Errorf("the caller answers: %d", code)
		}
		step.do(view.ID)
		for _, name := range []string{"a1", "b2", "c4"} {
			if seen := h.current(name); seen != nil {
				t.Errorf("%s still sees %+v", name, seen)
			}
		}
		if got := h.lines("a1", "b2"); !strings.HasSuffix(got, "a1"+step.want) {
			t.Errorf("%s, want %s", got, step.want)
		}
		// Too late for anything else.
		if code := h.act("b2", view.ID, "answer"); code != 404 {
			t.Errorf("answered after the end: %d", code)
		}
		h.act("b2", view.ID, "end")
		if got := h.lines("a1", "b2"); !strings.HasSuffix(got, "a1"+step.want) {
			t.Errorf("a second end left %s", got)
		}
		room, _ := h.store.Direct(h.who["a1"].ID, h.who["b2"].ID)
		events, _ := h.store.Events(room, h.who["b2"].ID, -1)
		h.store.See(room, h.who["b2"].ID, events[len(events)-1].Seq)
	}

	// What somebody wrote before and nobody read stays news, one's own words do not count.
	room, _ := h.store.Direct(h.who["a1"].ID, h.who["b2"].ID)
	h.store.Send(room, h.who["b2"], store.Message{ID: "own", Version: 1})
	view, _ := h.call("a1", "b2")
	h.act("b2", view.ID, "end")
	if got := h.unread("b2", "a1"); got != 0 {
		t.Errorf("%d unread after own words and a declined call", got)
	}
	h.store.Send(room, h.who["a1"], store.Message{ID: "news", Version: 1})
	view, _ = h.call("a1", "b2")
	h.act("b2", view.ID, "end")
	if got := h.unread("b2", "a1"); got != 1 {
		t.Errorf("%d unread after one message and a declined call", got)
	}
}

func TestHowTheLastCallEnded(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "e3")
	h.join("c4", h.who["b2"].ID) // a second device of b2, which only rings
	agree := func(id string, interrupted bool) {
		t.Helper()
		for _, name := range []string{"a1", "b2"} {
			if last := h.last(name); last == nil || *last != (lastCall{id, pageOf(name), interrupted}) {
				t.Errorf("%s: %+v", name, last)
			}
		}
		for _, name := range []string{"c4", "e3"} {
			if last := h.last(name); last != nil {
				t.Errorf("%s was not in the call: %+v", name, last)
			}
		}
	}
	view, _ := h.call("a1", "b2")
	h.act("b2", view.ID, "end")
	if last := h.last("a1"); last != nil {
		t.Errorf("nobody answered: %+v", last)
	}
	for _, failed := range []bool{true, false} {
		view, _ = h.call("a1", "b2")
		h.act("b2", view.ID, "answer")
		h.ask("b2", "POST", "/api/calls/"+view.ID+"/end", map[string]any{"failed": failed}, nil)
		agree(view.ID, failed)
		// The word of the other side comes later and changes nothing, and neither does a call that nobody answers.
		h.ask("a1", "POST", "/api/calls/"+view.ID+"/end", map[string]any{"failed": !failed}, nil)
		next, _ := h.call("a1", "b2")
		agree(view.ID, failed)
		h.act("a1", next.ID, "end")
		agree(view.ID, failed)
	}
}

func TestOnlyTheTwoDevicesGetIn(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "e3")
	h.join("c4", h.who["b2"].ID)
	h.join("d5", h.who["a1"].ID)
	view, _ := h.call("a1", "b2")
	for name, want := range map[string]int{"a1": 200, "b2": 404} {
		var in struct{ Grant string }
		if code := h.ask(name, "POST", "/api/calls/"+view.ID+"/join", map[string]any{}, &in); code != want || in.Grant != "" {
			t.Errorf("%s before the answer: %d, %q", name, code, in.Grant)
		}
	}
	if code := h.act("c4", view.ID, "answer"); code != 200 {
		t.Fatalf("answer: %d", code)
	}
	if code := h.act("c4", view.ID, "answer"); code != 200 {
		t.Errorf("the same answer again: %d", code)
	}
	if code := h.ask("c4", "POST", "/api/calls/"+view.ID+"/answer", map[string]any{"page": pageOf("ff")}, nil); code != 404 {
		t.Errorf("another window answers too: %d", code)
	}
	for name, want := range map[string]int{"a1": 200, "c4": 200, "b2": 404, "d5": 404, "e3": 404} {
		var in struct{ Grant string }
		if code := h.ask(name, "POST", "/api/calls/"+view.ID+"/join", map[string]any{}, &in); code != want {
			t.Errorf("%s joins: %d", name, code)
		} else if want == 200 {
			token, err := jwt.Parse(in.Grant, func(*jwt.Token) (any, error) { return []byte("secret"), nil })
			if err != nil {
				t.Fatal(err)
			}
			claims := token.Claims.(jwt.MapClaims)
			if claims["sub"] != h.who[name].Device || claims["name"] != h.who[name].Name || claims["video"].(map[string]any)["room"] != view.ID {
				t.Errorf("%s gets %v", name, claims)
			}
		}
		if seen := h.current(name); (seen != nil) != (want == 200) {
			t.Errorf("%s sees %+v", name, seen)
		}
	}
	// A device that lost the race cannot end what it is not in.
	if h.act("b2", view.ID, "end"); h.current("a1") == nil {
		t.Error("the other device ended the call")
	}
	if code := h.ask("a1", "POST", "/api/calls/"+view.ID+"/join", map[string]any{"page": "x"}, nil); code != 400 {
		t.Errorf("a page without an ID: %d", code)
	}
}

func TestBusy(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "e3")
	h.join("d5", h.who["a1"].ID)
	first, _ := h.call("a1", "b2")
	elsewhere := map[string]any{"account": h.who["e3"].ID, "page": pageOf("ff")}
	if code := h.ask("a1", "POST", "/api/calls", elsewhere, nil); code != 409 {
		t.Errorf("a second call from another window: %d", code)
	}
	if view, code := h.call("d5", "e3"); code != 409 || view != nil {
		t.Errorf("a second call of the same person: %d, %+v", code, view)
	}
	for range 2 { // while it rings, and after the answer
		for _, other := range []string{"a1", "b2"} {
			if view, code := h.call("e3", other); code != 200 || view != nil {
				t.Errorf("calling a busy person: %d, %+v", code, view)
			}
		}
		h.act("b2", first.ID, "answer")
	}
	if got, want := h.lines("e3", "b2"), `e3 busy e3 busy 0 2`; got != want {
		t.Errorf("%s, want %s", got, want)
	}
	if h.act("a1", first.ID, "end"); h.current("b2") != nil {
		t.Error("the call goes on")
	}
	if view, _ := h.call("e3", "b2"); view == nil {
		t.Error("still busy after the end")
	}
	if _, code := h.call("e3", "e3"); code != 404 {
		t.Errorf("calling oneself: %d", code)
	}
}

// The end of the last call can still be on its way, or its window never heard that it began.
func TestALaterAttemptEndsTheLastCall(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "e3")
	dial := func(name, other string, attempt int) (view *callView, code int) {
		t.Helper()
		code = h.ask(name, "POST", "/api/calls", map[string]any{"account": h.who[other].ID, "attempt": attempt}, &view)
		return view, code
	}
	first, _ := dial("a1", "b2", 2)
	second, code := dial("a1", "b2", 3)
	if code != 200 || second == nil || second.ID == first.ID || second.Answered {
		t.Fatalf("%d, %+v", code, second)
	}
	if got, want := h.lines("a1", "b2"), `a1 cancelled 0 1`; got != want {
		t.Errorf("%s, want %s", got, want)
	}
	h.act("b2", second.ID, "answer")
	h.act("b2", second.ID, "join")
	// Now all the late words of the earlier attempts arrive.
	h.ask("a1", "POST", "/api/calls/"+first.ID+"/end", map[string]any{"attempt": 2}, nil)
	h.ask("a1", "POST", "/api/calls/"+second.ID+"/end", map[string]any{"attempt": 2, "failed": true}, nil)
	for attempt := range 4 { // the last one is the second attempt once more
		if view, code := dial("a1", "b2", attempt); code != 409 || view != nil {
			t.Errorf("attempt %d: %d, %+v", attempt, code, view)
		}
	}
	for _, name := range []string{"a1", "b2"} {
		if seen := h.current(name); seen == nil || seen.ID != second.ID {
			t.Fatalf("%s sees %+v", name, seen)
		}
	}
	// Also the one who answered can call again, and somebody else.
	third, _ := dial("b2", "e3", 1)
	if third == nil || h.current("a1") != nil {
		t.Fatalf("%+v, and a1 sees %+v", third, h.current("a1"))
	}
	for _, name := range []string{"a1", "b2"} {
		if last := h.last(name); last == nil || last.ID != second.ID || !last.Interrupted {
			t.Errorf("%s: %+v", name, last)
		}
	}
	if got, want := h.lines("a1", "b2"), `a1 cancelled a1 ended 0 1`; got != want {
		t.Errorf("%s, want %s", got, want)
	}
	if seen := h.current("e3"); seen == nil || seen.ID != third.ID {
		t.Errorf("e3 sees %+v", seen)
	}
}

// The first answer got lost, so the window calls back while it still rings, and both are in the same call. What the first
// attempt still has to say comes after that.
func TestALaterAttemptInTheSameCall(t *testing.T) {
	h := newHousehold(t, "a1", "b2")
	call, _ := h.call("a1", "b2")
	view := &callView{}
	h.ask("b2", "POST", "/api/calls", map[string]any{"account": h.who["a1"].ID, "attempt": 2}, &view)
	if view == nil || view.ID != call.ID || !view.Answered {
		t.Fatalf("%+v", view)
	}
	for what, want := range map[string]int{"answer": 404, "join": 404, "end": 200} {
		if code := h.ask("b2", "POST", "/api/calls/"+call.ID+"/"+what, map[string]any{"attempt": 1, "failed": true}, nil); code != want {
			t.Errorf("%s: %d", what, code)
		}
		if h.current("a1") == nil || h.current("b2") == nil {
			t.Fatalf("a late %s ends the call", what)
		}
	}
	// The window goes on in further attempts, and the last one counts.
	for attempt := 2; attempt < 4; attempt++ {
		if code := h.ask("b2", "POST", "/api/calls/"+call.ID+"/join", map[string]any{"attempt": attempt}, nil); code != 200 {
			t.Errorf("attempt %d: %d", attempt, code)
		}
	}
	h.ask("b2", "POST", "/api/calls/"+call.ID+"/end", map[string]any{"attempt": 2}, nil)
	if h.current("a1") == nil {
		t.Error("the attempt before ends the call")
	}
	h.ask("b2", "POST", "/api/calls/"+call.ID+"/end", map[string]any{"attempt": 3}, nil)
	if h.current("a1") != nil {
		t.Error("the call goes on")
	}
}

func TestBothCallAtOnce(t *testing.T) {
	h := newHousehold(t, "a1", "b2")
	first, _ := h.call("a1", "b2")
	second, code := h.call("b2", "a1")
	if code != 200 || second == nil || second.ID != first.ID || !second.Answered {
		t.Fatalf("%d, %+v", code, second)
	}
	for _, name := range []string{"a1", "b2"} {
		if code := h.act(name, first.ID, "join"); code != 200 {
			t.Errorf("%s joins: %d", name, code)
		}
	}
}

// Whatever comes first decides, and both sides and the history agree on it.
func TestAnswerRacesTheEnd(t *testing.T) {
	h := newHousehold(t, "a1", "b2")
	h.join("c4", h.who["b2"].ID)
	seen := map[string]int{}
	for i := range 60 {
		view, _ := h.call("a1", "b2")
		codes := map[string]int{}
		var mu sync.Mutex
		var all sync.WaitGroup
		for _, act := range []struct{ name, what string }{{"b2", "answer"}, {"c4", "answer"}, {"a1", "end"}} {
			all.Go(func() {
				if act.what == "end" {
					time.Sleep(time.Duration(i%6) * 100 * time.Microsecond)
				}
				code := h.act(act.name, view.ID, act.what)
				mu.Lock()
				defer mu.Unlock()
				codes[act.name] = code
			})
		}
		all.Wait()
		answered := codes["b2"] == 200 || codes["c4"] == 200
		if codes["b2"] == 200 && codes["c4"] == 200 {
			t.Fatal("two devices answered")
		}
		for name := range codes {
			if left := h.current(name); left != nil {
				t.Fatalf("%s still sees %+v", name, left)
			}
		}
		room, _ := h.store.Direct(h.who["a1"].ID, h.who["b2"].ID)
		events, _ := h.store.Events(room, h.who["a1"].ID, int64(i))
		want := "cancelled"
		if answered {
			want = "ended"
		}
		if len(events) != 1 || events[0].Call != want || events[0].ID != view.ID {
			t.Fatalf("answers %v left %+v", codes, events)
		}
		seen[want]++
	}
	t.Log(seen)
}

func hurry(t *testing.T, faster pace) {
	before := usual
	t.Cleanup(func() { usual = before })
	usual = faster
}

func TestNobodyAnswers(t *testing.T) {
	hurry(t, pace{time.Hour, time.Hour, 300 * time.Millisecond, time.Hour, 10 * time.Millisecond})
	h := newHousehold(t, "a1", "b2")
	began := time.Now()
	view, _ := h.call("a1", "b2")
	eventually(t, "it stops ringing", func() bool { return h.current("b2") == nil })
	if took := time.Since(began); took < 300*time.Millisecond {
		t.Errorf("stopped after %v", took)
	}
	eventually(t, "missed", func() bool { return h.lines("a1", "b2") == `a1 missed 0 1` })
	if code := h.act("b2", view.ID, "answer"); code != 404 {
		t.Errorf("answered too late: %d", code)
	}
}

func TestASideThatIsGoneEndsTheCall(t *testing.T) {
	hurry(t, pace{50 * time.Millisecond, time.Second, time.Hour, 400 * time.Millisecond, 10 * time.Millisecond})
	h := newHousehold(t, "a1", "b2")
	anna, peter := listen(h.open("a1", pageOf("a1"))), listen(h.open("b2", pageOf("b2")))
	view, _ := h.call("a1", "b2")
	h.act("b2", view.ID, "answer")
	h.act("b2", view.ID, "join")
	h.act("a1", view.ID, "join")

	// A page that comes back in time keeps its call, also more than once.
	for range 3 {
		anna.CloseNow()
		time.Sleep(200 * time.Millisecond)
		anna = listen(h.open("a1", pageOf("a1")))
		time.Sleep(100 * time.Millisecond)
	}
	if h.current("a1") == nil || h.current("b2") == nil {
		t.Fatal("the call ended although both are there")
	}
	// Another window of the same device is not the one that holds the call.
	listen(h.open("b2", pageOf("ff")))
	peter.CloseNow()
	eventually(t, "the call ends", func() bool { return h.current("a1") == nil })
	eventually(t, "the line", func() bool { return strings.HasPrefix(h.lines("a1", "b2"), "a1 ended") })
	if last := h.last("a1"); last == nil || !last.Interrupted {
		t.Errorf("nobody hung up: %+v", last)
	}

	// It takes over when it joins.
	view, _ = h.call("a1", "b2")
	h.act("b2", view.ID, "answer")
	h.act("a1", view.ID, "join")
	if code := h.ask("b2", "POST", "/api/calls/"+view.ID+"/join", map[string]any{"page": pageOf("ff"), "from": h.place("b2")}, nil); code != 200 {
		t.Fatalf("taking over: %d", code)
	}
	time.Sleep(600 * time.Millisecond)
	if h.current("a1") == nil {
		t.Error("the call ended although another window holds it")
	}
}

// Both pages are open, but one of them never gets into the room: its microphone waits for a permission, or the answer
// about the new call got lost.
func TestASideThatNeverJoinsEndsTheCall(t *testing.T) {
	hurry(t, pace{time.Hour, time.Hour, time.Hour, 300 * time.Millisecond, 10 * time.Millisecond})
	h := newHousehold(t, "a1", "b2")
	listen(h.open("a1", pageOf("a1")))
	listen(h.open("b2", pageOf("b2")))
	for _, name := range []string{"a1", "b2"} {
		view, _ := h.call("a1", "b2")
		h.act("b2", view.ID, "answer")
		h.act(name, view.ID, "join")
		if h.current("b2") == nil {
			t.Fatal("ended at once")
		}
		eventually(t, "the call ends", func() bool { return h.current("a1") == nil && h.current("b2") == nil })
	}
}

// Windows of one browser: one of them holds the call until another one takes it over, and trouble in another one does
// not end it.
func TestWindows(t *testing.T) {
	h := newHousehold(t, "a1", "b2")
	view, _ := h.call("a1", "b2")
	attempts := map[string]int{} // of each window, one more whenever its person presses a button
	in := func(want int, what, page, from string) {
		t.Helper()
		body := map[string]any{"page": page, "from": from, "attempt": attempts[page]}
		if code := h.ask("a1", "POST", "/api/calls/"+view.ID+"/"+what, body, nil); code != want {
			t.Fatalf("%s: %d", what, code)
		}
	}
	fail := func(page, from string) {
		body := map[string]any{"page": page, "from": from, "attempt": attempts[page], "failed": true}
		h.ask("a1", "POST", "/api/calls/"+view.ID+"/end", body, nil)
	}
	first := pageOf("a1")
	second := h.open("a1", pageOf("ff"))
	second.Read(t.Context()) // its first word, so the server knows it
	listen(second)
	for _, ringing := range []bool{true, false} {
		in(200, "join", first, "")
		attempts[pageOf("ff")]++
		in(404, "join", pageOf("ff"), "")
		in(404, "join", pageOf("ff"), pageOf("ee"))
		before := h.place("a1")
		in(200, "join", pageOf("ff"), before)
		in(200, "join", pageOf("ff"), before) // the answer got lost
		in(404, "join", first, "")            // late
		in(404, "join", first, before)
		in(200, "end", first, "")
		fail(first, before)
		attempts[first]++
		fail(first, h.place("a1"))            // it could not take it back, and the other one is open
		in(404, "join", first, h.place("a1")) // the request was only slow, and nobody waits for it any more
		if seen := h.current("a1"); seen == nil || seen.Page != pageOf("ff") || seen.Answered == ringing {
			t.Errorf("a1 sees %+v", seen)
		}
		attempts[first]++
		in(200, "join", first, h.place("a1"))
		h.act("b2", view.ID, "answer")
	}
	if seen := h.current("b2"); seen == nil || seen.Page != pageOf("b2") {
		t.Errorf("b2 sees %+v", seen)
	}
	in(200, "end", first, "")
	if h.current("b2") != nil {
		t.Error("the window that holds the call cannot end it")
	}
	// Any window ends a call if it knows where the call is.
	view, _ = h.call("a1", "b2")
	if in(200, "end", pageOf("ee"), "x"); h.current("b2") == nil {
		t.Error("a window ends what it does not know")
	}
	if in(200, "end", pageOf("ee"), h.place("a1")); h.current("b2") != nil {
		t.Error("it rings on")
	}
	// The window that held the call is gone, and the one that is there now has a problem.
	view, _ = h.call("a1", "b2")
	if fail(pageOf("ff"), h.place("a1")); h.current("b2") != nil {
		t.Error("it rings on although nobody can talk")
	}
	// One window declines, but meanwhile another one of the same browser answered.
	view, _ = h.call("a1", "b2")
	h.act("b2", view.ID, "answer")
	decline := func() { h.ask("b2", "POST", "/api/calls/"+view.ID+"/end", map[string]any{"page": pageOf("dd")}, nil) }
	if decline(); h.current("b2") == nil {
		t.Error("a late decline hangs up")
	}
	h.act("b2", view.ID, "end")
	view, _ = h.call("a1", "b2")
	if decline(); h.current("a1") != nil {
		t.Error("it rings on after a decline")
	}
}

// A window tells the server to hang up, and the answer gets lost, so it asks again. Meanwhile the person came back.
func TestAWordAboutAnEarlierPlace(t *testing.T) {
	h := newHousehold(t, "a1", "b2")
	view, _ := h.call("a1", "b2")
	h.act("b2", view.ID, "answer")
	first, before := pageOf("b2"), h.place("b2")
	join := func(page, from string, attempt int) int {
		return h.ask("b2", "POST", "/api/calls/"+view.ID+"/join", map[string]any{"page": page, "from": from, "attempt": attempt}, nil)
	}
	join(pageOf("ff"), before, 1)
	join(first, h.place("b2"), 2) // the same window has it again
	now := h.place("b2")
	for _, failed := range []bool{false, true} {
		h.ask("b2", "POST", "/api/calls/"+view.ID+"/end", map[string]any{"page": pageOf("dd"), "from": before, "failed": failed}, nil)
	}
	if code := join(pageOf("dd"), before, 1); code != 404 || h.place("b2") != now {
		t.Errorf("a late request takes the call: %d", code)
	}
	if join(first, "", 2); h.place("b2") != now {
		t.Error("asking twice makes another place")
	}
}

// Time counts before a request, also if nobody looked at the clock yet.
func TestTooLate(t *testing.T) {
	hurry(t, pace{time.Hour, time.Hour, 200 * time.Millisecond, 200 * time.Millisecond, time.Hour})
	h := newHousehold(t, "a1", "b2")
	view, _ := h.call("a1", "b2")
	time.Sleep(300 * time.Millisecond)
	if code := h.act("b2", view.ID, "answer"); code != 404 {
		t.Errorf("answered after the ringing: %d", code)
	}
	view, _ = h.call("a1", "b2")
	h.act("b2", view.ID, "answer")
	h.act("b2", view.ID, "join")
	time.Sleep(300 * time.Millisecond)
	if code := h.act("a1", view.ID, "join"); code != 404 {
		t.Errorf("joined after the time for it: %d", code)
	}
	if got := h.lines("a1", "b2"); !strings.HasPrefix(got, "a1 missed a1 ended") {
		t.Errorf("the lines are %q", got)
	}
}

// One screen at a time. Whoever begins must know the last one, so a request that comes late changes nothing.
func TestTurns(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "e3")
	h.join("d5", h.who["a1"].ID)
	view, _ := h.call("a1", "b2")
	id := func(name string) string { return strings.Repeat(name, 16) }
	show := func(want int, name, from, to string) {
		t.Helper()
		body := map[string]any{"from": from, "to": to}
		if code := h.ask(name, "POST", "/api/calls/"+view.ID+"/show", body, nil); code != want {
			t.Errorf("%s shows %.2s after %.2s: %d", name, to, from, code)
		}
	}
	is := func(show, presenter string) {
		t.Helper()
		for _, name := range []string{"a1", "b2"} {
			if seen := h.current(name); seen.Show != show || seen.Presenter != h.who[presenter].ID {
				t.Errorf("%s sees %.2s of %s", name, seen.Show, seen.Presenter)
			}
		}
	}
	show(404, "a1", "", id("01")) // it still rings
	h.act("b2", view.ID, "answer")
	is("", "")

	show(200, "a1", "", id("00"))
	show(200, "a1", id("00"), id("01"))
	show(200, "a1", id("00"), "") // stops the one before, too late
	show(409, "b2", "", id("02")) // both began at the same time
	is(id("01"), "a1")
	show(200, "a1", "", id("01")) // the answer got lost
	show(200, "b2", id("01"), id("03"))
	is(id("03"), "b2")
	show(200, "a1", id("01"), "") // stops too late
	show(200, "a1", id("03"), "") // not hers
	show(409, "a1", "", id("01")) // the first request once more
	is(id("03"), "b2")

	show(200, "a1", id("03"), id("04"))
	show(200, "b2", id("03"), "")
	is(id("04"), "a1")
	show(200, "a1", id("04"), "")
	is(id("04"), "")
	show(409, "b2", id("03"), id("05")) // began before the last screen
	show(409, "a1", id("04"), id("04")) // the same screen does not come back
	show(200, "b2", id("04"), id("05")) // began while it was shown
	is(id("05"), "b2")

	for _, name := range []string{"d5", "e3"} { // another device, a stranger
		show(404, name, id("05"), id("06"))
	}
	show(400, "a1", id("05"), "x")
	other := map[string]any{"page": pageOf("ff"), "from": id("05"), "to": id("06")}
	if code := h.ask("b2", "POST", "/api/calls/"+view.ID+"/show", other, nil); code != 404 {
		t.Errorf("a window that does not hold the call: %d", code)
	}
	is(id("05"), "b2")
	// Another window takes the call over, and nobody shows anything any more.
	h.act("a1", view.ID, "join")
	h.act("b2", view.ID, "join")
	is(id("05"), "b2")
	h.ask("b2", "POST", "/api/calls/"+view.ID+"/join", map[string]any{"page": pageOf("ff"), "from": h.place("b2")}, nil)
	is(id("05"), "")
}

// A line that takes words but never answers is dead.
func TestASilentLineIsGone(t *testing.T) {
	hurry(t, pace{50 * time.Millisecond, 200 * time.Millisecond, time.Hour, time.Hour, time.Hour})
	h := newHousehold(t, "a1", "b2")
	line := h.open("a1", pageOf("a1"))
	time.Sleep(600 * time.Millisecond) // nobody reads, so nobody answers the ping
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	for err := error(nil); err == nil; {
		_, _, err = line.Read(ctx)
	}
	if ctx.Err() != nil {
		t.Error("the server still holds the line")
	}
}
