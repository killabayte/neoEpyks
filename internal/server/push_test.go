package server

import (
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
		{"b3", "answer", []string{"b2 answered"}},
	} {
		call, _ := h.call("a1", "b2")
		h.arrive(call.ID, "b2 ring", "b3 ring")
		h.act(c.who, call.ID, c.what)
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
	h.act("a1", first.ID, "end")
	second, _ := h.call("a1", "b2")
	if first.ID == second.ID {
		t.Fatal("the same call")
	}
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
	h.pushes.Arrived(6)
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
	there := func(name string) bool {
		t.Helper()
		all, err := h.store.Pushes(h.who[name].ID)
		if err != nil {
			t.Fatal(err)
		}
		return slices.ContainsFunc(all, func(p store.Push) bool { return p.Device == h.who[name].Device })
	}
	status := 500
	asked := make(chan struct{})
	h.pushes.Answers = func(name string) (int, http.Header) {
		if name != "b2" {
			return 0, nil
		}
		if status == 410 {
			asked <- struct{}{}
			<-asked
		}
		return status, nil
	}
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID, "b3 ring")
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")
	if !there("b2") {
		t.Error("forgotten although the push service has a bad day")
	}

	// The browser gets a new address while the old one is refused.
	status = 410
	call, _ = h.call("a1", "b2")
	<-asked
	fresh := h.pushes.Subscribe("fresh")
	if code := h.subscribes("b2", fresh); code != 200 {
		t.Fatal(code)
	}
	asked <- struct{}{}
	h.arrive(call.ID, "b3 ring")
	if !there("b2") {
		t.Error("the new address went with the old one")
	}
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")

	h.listens("b2")
	call, _ = h.call("a1", "b2")
	<-asked
	asked <- struct{}{}
	eventually(t, "forgotten", func() bool { return !there("b2") })
	h.arrive(call.ID, "b3 ring")
}

func TestWhoeverIsSignedInListens(t *testing.T) {
	h := newHousehold(t, "a1", "b2", "c4")
	h.listens("b2", "c4")
	// Maria signs in where Peter was. The browser keeps its address.
	all, _ := h.store.Pushes(h.who["b2"].ID)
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
