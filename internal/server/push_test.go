package server

import (
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/killabayte/neoEpyks/internal/store"
)

// listens lets the browser of a person hear of calls while its page is closed.
func (h *household) listens(names ...string) {
	h.t.Helper()
	for _, name := range names {
		if code := h.subscribes(name, h.pushes.Subscribe(name)); code != 200 {
			h.t.Fatalf("%s subscribes: %d", name, code)
		}
	}
}

func (h *household) subscribes(name string, to store.Push) int {
	h.t.Helper()
	return h.ask(name, "PUT", "/api/push", map[string]any{"endpoint": to.Endpoint,
		"keys": map[string]any{"p256dh": to.P256dh, "auth": to.Auth}, "language": to.Language}, nil)
}

// arrive waits for the words about a call, "browser word" each, in any order.
func (h *household) arrive(call string, want ...string) {
	h.t.Helper()
	var got []string
	for _, m := range h.pushes.Arrived(len(want)) {
		got = append(got, m.To+" "+m.Kind)
		if m.Call != call || m.Device != h.who[m.To].Device || m.Language != "en" || m.Urgency != "high" {
			h.t.Errorf("%+v", m)
		}
		left, _ := strconv.Atoi(m.TTL)
		if most := map[bool]int{true: 30, false: 120}[m.Kind == "ring"]; left < 1 || left > most {
			h.t.Errorf("%s may arrive for %d seconds", m.Kind, left)
		}
		if m.Length < 4000 {
			h.t.Errorf("%s shows its length, %d", m.Kind, m.Length)
		}
	}
	slices.Sort(got)
	if strings.Join(got, ", ") != strings.Join(want, ", ") {
		h.t.Errorf("arrived: %q, want %q", got, want)
	}
}

type invitation struct {
	Caller, Name string
	Group        bool
	Left         int
}

// rings is what a browser learns that asks after a call.
func (h *household) rings(name, call string) (is invitation, code int) {
	h.t.Helper()
	code = h.ask(name, "GET", "/api/calls/"+call+"/ring", nil, &is)
	return is, code
}

func (h *household) silent(call string, names ...string) {
	h.t.Helper()
	for _, name := range names {
		if is, code := h.rings(name, call); code != 404 {
			h.t.Errorf("it rings for %s: %d %+v", name, code, is)
		}
	}
}

// Peter has a computer b2 and a phone b3. Anna calls.
func newPair(t *testing.T) *household {
	t.Helper()
	h := newHousehold(t, "a1", "b2")
	h.join("b3", h.who["b2"].ID)
	h.listens("a1", "b2", "b3")
	return h
}

func TestACallReachesClosedPages(t *testing.T) {
	h := newPair(t)
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID, "b2 ring", "b3 ring")
	for _, name := range []string{"b2", "b3"} {
		is, code := h.rings(name, call.ID)
		if code != 200 || is.Caller != "a1" || is.Group || is.Left < 25_000 || is.Left > 30_000 {
			t.Errorf("%s: %d %+v", name, code, is)
		}
		if view := h.current(name); view.Left < 25_000 || view.Left > 30_000 {
			t.Errorf("the page of %s knows %+v", name, view)
		}
	}
	h.silent(call.ID, "a1")
	if view := h.current("a1"); view.Left != 0 {
		t.Errorf("rings for Anna: %+v", view)
	}

	h.act("b3", call.ID, "answer")
	h.arrive(call.ID, "b2 answered")
	h.silent(call.ID, "b2", "b3")
	h.act("a1", call.ID, "end")
	h.arrive(call.ID)
}

func TestACallThatIsOverRingsNoMore(t *testing.T) {
	h := newPair(t)
	for _, c := range []struct {
		who, what string
		want      []string
	}{
		{"a1", "end", []string{"b2 missed", "b3 missed"}},
		{"b2", "end", []string{"b3 declined"}},
		{"b2", "fail", []string{"b3 missed"}}, // pressed the green button, but nothing came of it
		{"b3", "answer", []string{"b2 answered"}},
	} {
		call, _ := h.call("a1", "b2")
		h.arrive(call.ID, "b2 ring", "b3 ring")
		if c.what == "fail" {
			h.ask(c.who, "POST", "/api/calls/"+call.ID+"/end", map[string]any{"failed": true}, nil)
		} else {
			h.act(c.who, call.ID, c.what)
		}
		h.arrive(call.ID, c.want...)
		h.silent(call.ID, "b2", "b3")
		h.act("a1", call.ID, "end")
	}
	h.arrive("")
}

// Both press the button at the same time.
func TestWhoeverCallsBackHasAnswered(t *testing.T) {
	h := newPair(t)
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID, "b2 ring", "b3 ring")
	h.call("b2", "a1")
	h.arrive(call.ID, "b3 answered")
}

func TestNobodyAnswersAClosedPage(t *testing.T) {
	hurry(t, pace{time.Hour, time.Hour, 1500 * time.Millisecond, time.Hour, 10 * time.Millisecond})
	h := newPair(t)
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID, "b2 ring", "b3 ring")
	eventually(t, "it stops ringing", func() bool { return h.current("b2") == nil })
	h.arrive(call.ID, "b2 missed", "b3 missed")
}

func TestTheCallOfAGroupRingsUntilEachOneDecides(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c4", "d5")
	f.listens("a1", "b2", "c4", "d5")
	call, _ := f.ring("a1", nil)
	f.arrive(call.ID, "b2 ring", "c4 ring", "d5 ring")
	if is, code := f.rings("b2", call.ID); code != 200 || is.Caller != "a1" || !is.Group || is.Name != "" {
		t.Errorf("%d %+v", code, is)
	}
	// One phone each, so nobody has to be told what they did themselves.
	f.act("b2", call.ID, "answer")
	f.act("d5", call.ID, "end")
	f.arrive(call.ID)
	f.silent(call.ID, "b2", "d5")
	if is, code := f.rings("c4", call.ID); code != 200 || is.Caller != "a1" {
		t.Errorf("the others talk: %d %+v", code, is)
	}
	f.act("a1", call.ID, "end")
	f.act("b2", call.ID, "end")
	f.arrive(call.ID, "c4 missed")

	named := strings.Repeat("1e", 16)
	if _, err := f.store.Group(named, f.who["a1"].ID, "Family", []string{f.who["b2"].ID, f.who["c4"].ID}); err != nil {
		t.Fatal(err)
	}
	call, _ = f.ring("a1", map[string]any{"room": named, "attempt": 1})
	f.arrive(call.ID, "b2 ring", "c4 ring")
	if is, _ := f.rings("b2", call.ID); is.Name != "Family" {
		t.Errorf("%+v", is)
	}
	f.silent(call.ID, "d5")
}

// A word about the last call says nothing about the next one.
func TestTheNextCallIsAnotherOne(t *testing.T) {
	h := newPair(t)
	first, _ := h.call("a1", "b2")
	h.arrive(first.ID, "b2 ring", "b3 ring")
	h.act("a1", first.ID, "end")
	second, _ := h.call("a1", "b2")
	if first.ID == second.ID {
		t.Fatal("the same call")
	}
	h.arriveOf("b2 missed "+first.ID, "b3 missed "+first.ID, "b2 ring "+second.ID, "b3 ring "+second.ID)
	h.silent(first.ID, "b2")
	if _, code := h.rings("b2", second.ID); code != 200 {
		t.Errorf("the second call: %d", code)
	}
	if code := h.act("b2", first.ID, "answer"); code != 404 {
		t.Errorf("an old answer: %d", code)
	}
	h.act("b2", first.ID, "end")
	if view := h.current("b2"); view == nil || view.ID != second.ID || !view.Rings {
		t.Errorf("an old refusal left %+v", view)
	}

	// The same window gives its call up and begins another one, all in one request.
	third, _ := h.again("a1", "b2", "", 1)
	if third == nil || third.ID == second.ID {
		t.Fatalf("the third call: %+v", third)
	}
	h.arriveOf("b2 missed "+second.ID, "b3 missed "+second.ID, "b2 ring "+third.ID, "b3 ring "+third.ID)

	// Whoever names a call never begins another one.
	if view, code := h.again("a1", "b2", third.ID, 2); view != nil || code != 200 {
		t.Errorf("instead of the third call: %d %+v", code, view)
	}
	h.arrive(third.ID, "b2 missed", "b3 missed")
}

// arriveOf waits for words about several calls, in any order.
func (h *household) arriveOf(want ...string) {
	h.t.Helper()
	var got []string
	for _, m := range h.pushes.Arrived(len(want)) {
		got = append(got, m.To+" "+m.Kind+" "+m.Call)
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		h.t.Errorf("arrived: %q\nwant %q", got, want)
	}
}

// again calls with a later attempt of the same window.
func (h *household) again(name, other, call string, attempt int) (view *callView, code int) {
	h.t.Helper()
	code = h.ask(name, "POST", "/api/calls", map[string]any{"account": h.who[other].ID, "call": call, "attempt": attempt}, &view)
	return view, code
}

// Only who heard that it rings hears that it does not any more.
func TestWhoeverComesOrGoesWhileItRings(t *testing.T) {
	h := newPair(t)
	h.join("b4", h.who["b2"].ID)
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID, "b2 ring", "b3 ring")
	h.listens("b4")
	h.store.Revoke(h.who["b3"].Device)
	h.act("a1", call.ID, "end")
	h.arrive(call.ID, "b2 missed")

	call, _ = h.call("a1", "b2")
	h.arrive(call.ID, "b2 ring", "b4 ring")
	h.ask("b4", "DELETE", "/api/push", nil, nil)
	h.act("a1", call.ID, "end")
	h.arrive(call.ID, "b2 missed")
}

func TestAPushServiceHoldsUpNobody(t *testing.T) {
	h := newPair(t)
	release := make(chan struct{})
	h.pushes.Answers = func(name string) (int, http.Header) {
		if name == "b2" {
			<-release
		}
		return 0, nil
	}
	start := time.Now()
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID, "b3 ring")
	h.act("b3", call.ID, "answer")
	if took := time.Since(start); took > 3*time.Second {
		t.Errorf("took %v", took)
	}
	close(release)
	h.arrive(call.ID, "b2 answered", "b2 ring")
	h.silent(call.ID, "b2") // whatever came last
}

func TestAnAddressThatIsGone(t *testing.T) {
	h := newPair(t)
	there := func() string {
		t.Helper()
		all, err := h.store.Pushes(h.who["b2"].ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range all {
			if p.Device == h.who["b2"].Device {
				return p.Endpoint
			}
		}
		return ""
	}
	asked, release := make(chan string, 10), make(chan struct{})
	h.pushes.Answers = func(name string) (int, http.Header) {
		switch name {
		case "busy":
			asked <- name
			return 500, nil
		case "old":
			asked <- name
			<-release
			return 410, nil
		case "gone":
			return 410, nil
		}
		return 0, nil
	}
	wait := func(name string) {
		t.Helper()
		select {
		case got := <-asked:
			if got != name {
				t.Fatalf("%s was asked, want %s", got, name)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%s was not asked", name)
		}
	}
	// ring lets Peter's computer hear of a call at an address. His phone tells when all is said.
	ring := func(address store.Push) *callView {
		t.Helper()
		if code := h.subscribes("b2", address); code != 200 {
			t.Fatal(code)
		}
		call, _ := h.call("a1", "b2")
		h.arrive(call.ID, "b3 ring")
		return call
	}

	busy := h.pushes.Subscribe("busy")
	call := ring(busy)
	wait("busy")
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")

	call = ring(h.pushes.Subscribe("old"))
	wait("old")
	fresh := h.pushes.Subscribe("fresh")
	if code := h.subscribes("b2", fresh); code != 200 {
		t.Fatal(code)
	}
	close(release) // only now the push service says that the old one is gone
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")
	if got := there(); got != fresh.Endpoint {
		t.Errorf("after an answer about the old address: %q", got)
	}

	call = ring(h.pushes.Subscribe("gone"))
	eventually(t, "forgotten", func() bool { return there() == "" })
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")

	// A bad day of the push service is no reason to forget.
	call = ring(busy)
	wait("busy")
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")
	if got := there(); got != busy.Endpoint {
		t.Errorf("after an error of the push service: %q", got)
	}
}

// The rest of a request can come later than its beginning.
func TestABrowserIsRevokedInTheMiddleOfARequest(t *testing.T) {
	h := newPair(t)
	rest, more := io.Pipe()
	begun := make(chan struct{})
	answered := make(chan int)
	go func() {
		r, _ := http.NewRequest("POST", h.url+"/api/calls", io.MultiReader(readerFunc(func([]byte) (int, error) {
			close(begun)
			return 0, io.EOF
		}), strings.NewReader("{"), rest))
		r.Header = http.Header{"Cookie": {sessionCookie + "=" + strings.Repeat("a1", 32)}, "Device": {h.who["a1"].Device}}
		response, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Error(err)
			close(answered)
			return
		}
		response.Body.Close()
		answered <- response.StatusCode
	}()
	<-begun
	time.Sleep(100 * time.Millisecond) // until the server has the beginning
	h.store.Revoke(h.who["a1"].Device)
	more.Write([]byte(`"account":"` + h.who["b2"].ID + `","page":"` + pageOf("a1") + `"}`))
	more.Close()
	if code := <-answered; code != 410 {
		t.Errorf("a revoked browser calls: %d", code)
	}
	if view := h.current("b2"); view != nil {
		t.Errorf("it rings: %+v", view)
	}
	h.pushes.Arrived(0)
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

func TestWhoeverIsSignedInListens(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "c4")
	h.listens("b2", "c4")
	// Maria knows where Peter's browser listens, but does not sit at it.
	all, _ := h.store.Pushes(h.who["b2"].ID)
	other := h.pushes.Subscribe("other")
	other.Endpoint = all[0].Endpoint
	if code := h.subscribes("c4", other); code != 409 {
		t.Errorf("took the address of another browser: %d", code)
	}
	for _, name := range []string{"b2", "c4"} {
		if left, _ := h.store.Pushes(h.who[name].ID); len(left) != 1 {
			t.Errorf("%s has %+v", name, left)
		}
	}
	// Now she signs in there. The browser keeps its address.
	if code := h.subscribes("c4", all[0]); code != 200 {
		t.Fatal(code)
	}
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID)
	h.act("a1", call.ID, "end")

	h.listens("b2", "c4")
	if code := h.ask("b2", "DELETE", "/api/push", nil, nil); code != 200 {
		t.Fatal(code)
	}
	call, _ = h.call("a1", "b2")
	h.arrive(call.ID)
	h.act("a1", call.ID, "end")

	h.listens("b2")
	h.store.Revoke(h.who["b2"].Device)
	call, _ = h.call("a1", "b2")
	h.arrive(call.ID)
	if code := h.subscribes("b2", h.pushes.Subscribe("b2")); code != 410 {
		t.Errorf("a revoked browser subscribes: %d", code)
	}
}

func TestWhatABrowserMayAskFor(t *testing.T) {
	h := newHousehold(t, "a1")
	good := h.pushes.Subscribe("a1")
	var home struct{ PushKey string }
	if h.ask("a1", "GET", "/api/home", nil, &home); home.PushKey != h.pushes.Public {
		t.Errorf("the key is %q", home.PushKey)
	}
	for _, c := range []struct {
		change func(*store.Push)
		want   int
	}{
		{func(p *store.Push) {}, 200},
		{func(p *store.Push) { p.Language = "ru" }, 200},
		{func(p *store.Push) { p.Language = "de" }, 400},
		{func(p *store.Push) { p.Endpoint = "https://127.0.0.1/" }, 422},
		{func(p *store.Push) { p.P256dh = "AAAA" }, 422},
	} {
		to := good
		c.change(&to)
		if code := h.subscribes("a1", to); code != c.want {
			t.Errorf("%+v: %d, want %d", to, code, c.want)
		}
	}
	if all, _ := h.store.Pushes(h.who["a1"].ID); len(all) != 1 || all[0].Language != "ru" {
		t.Errorf("%+v", all)
	}
}
