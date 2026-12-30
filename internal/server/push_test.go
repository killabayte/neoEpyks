package server

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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
	return h.puts(name, to, false)
}

// puts is what a page does. kept: it already had this address.
func (h *household) puts(name string, to store.Push, kept bool) int {
	h.t.Helper()
	return h.ask(name, "PUT", "/api/push", map[string]any{"endpoint": to.Endpoint,
		"keys": map[string]any{"p256dh": to.P256dh, "auth": to.Auth}, "language": to.Language, "kept": kept}, nil)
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

	// Another language does not make it another browser, other keys do.
	h.listens("b4")
	call, _ = h.call("a1", "b2")
	h.arrive(call.ID, "b2 ring", "b4 ring")
	browsers, _ := h.store.Pushes(h.who["b2"].ID)
	for _, browser := range browsers {
		browser.Language = "ru"
		if browser.Device == h.who["b4"].Device {
			browser.Auth = h.pushes.Subscribe("b4").Auth
		}
		if err := h.store.Subscribe(browser, false); err != nil {
			t.Fatal(err)
		}
	}
	h.act("a1", call.ID, "end")
	if got := h.pushes.Arrived(1); len(got) != 1 || got[0].To != "b2" || got[0].Kind != "missed" || got[0].Language != "ru" {
		t.Errorf("%+v", got)
	}
}

// Whoever did not hear that it rings does not hear that it is over.
func TestARingThatNobodyHears(t *testing.T) {
	h := newPair(t)
	p := people{store: h.store, push: h.sender}
	// wake has to return although nobody ends the call.
	wake := func(until time.Time, over chan hush) {
		t.Helper()
		returned := make(chan struct{})
		go func() {
			p.wake(h.who["b2"].ID, "call", until, over)
			close(returned)
		}()
		select {
		case <-returned:
		case <-time.After(5 * time.Second):
			t.Fatal("still waits for the end of the call")
		}
	}
	over := make(chan hush, 1)
	over <- hush{"missed", "", time.Now().Add(time.Minute)}
	wake(time.Now().Add(time.Minute), over)                        // it is over already
	wake(time.Now().Add(900*time.Millisecond), make(chan hush, 1)) // almost

	hold := make(chan struct{})
	release := sync.OnceFunc(func() { close(hold) })
	defer release()
	h.pushes.Answers = func(name string) (int, http.Header) {
		if name == "slow" {
			<-hold
			return 500, nil
		}
		return 0, nil
	}
	slow := h.pushes.Subscribe("slow")
	var all sync.WaitGroup
	for range 100 {
		all.Add(1)
		if err := h.sender.Send(slow, []byte("{}"), time.Now().Add(time.Minute), func(error) { all.Done() }); err != nil {
			t.Fatal(err)
		}
	}
	wake(time.Now().Add(time.Minute), make(chan hush, 1)) // no place
	release()
	all.Wait()
	h.arrive("")
}

func TestAPushServiceHoldsUpNobody(t *testing.T) {
	h := newPair(t)
	hold := make(chan struct{})
	release := sync.OnceFunc(func() { close(hold) })
	defer release()
	h.pushes.Answers = func(name string) (int, http.Header) {
		if name == "b2" {
			<-hold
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
	release()
	h.arrive(call.ID, "b2 answered", "b2 ring")
	h.silent(call.ID, "b2") // whatever came last
}

// However late the server gets to it.
func TestTheLastWordIsNeededForTwoMinutesAfterTheEnd(t *testing.T) {
	h := newPair(t)
	over := make(chan hush, 1)
	go people{store: h.store, push: h.sender}.wake(h.who["b2"].ID, "call", time.Now().Add(time.Minute), over)
	h.pushes.Arrived(2)
	last := make(chan hush, 1)
	(&side{over: last}).quiet("missed", "")
	why := <-last
	if left := time.Until(why.until); left < 119*time.Second || left > 2*time.Minute {
		t.Errorf("needed for %v", left)
	}
	why.until = time.Now().Add(10500 * time.Millisecond)
	over <- why
	for _, m := range h.pushes.Arrived(2) {
		// It can have waited a little on its way here.
		if ttl, err := strconv.Atoi(m.TTL); err != nil || m.Kind != "missed" || ttl > 10 || ttl < int(time.Until(why.until).Seconds()) {
			t.Errorf("%+v", m)
		}
	}
}

func TestAnAddressThatIsGone(t *testing.T) {
	before := settles
	t.Cleanup(func() { settles = before })
	settles = 0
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
	asked, hold := make(chan string, 10), make(chan struct{})
	release := sync.OnceFunc(func() { close(hold) })
	defer release()
	h.pushes.Answers = func(name string) (int, http.Header) {
		switch name {
		case "busy":
			asked <- name
			return 500, nil
		case "old":
			asked <- name
			<-hold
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
	release() // only now the push service says that the old one is gone
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")
	if got := there(); got != fresh.Endpoint {
		t.Errorf("after an answer about the old address: %q", got)
	}

	gone := h.pushes.Subscribe("gone")
	call = ring(gone)
	eventually(t, "forgotten", func() bool { return there() == "" })
	// The browser may still believe in it. However often it says so, it hears that it needs another one.
	for range 2 {
		if code := h.puts("b2", gone, true); code != 409 || there() != "" {
			t.Errorf("a kept address that is gone: %d, %q", code, there())
		}
	}
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")

	// A bad day of the push service is no reason to forget.
	call = ring(busy)
	wait("busy")
	if code := h.puts("b2", busy, true); code != 200 {
		t.Errorf("a kept address: %d", code)
	}
	h.act("b2", call.ID, "end")
	h.arrive(call.ID, "b3 declined")
	if got := there(); got != busy.Endpoint {
		t.Errorf("after an error of the push service: %q", got)
	}
}

// Google does not know every new address at once.
func TestANewAddressCannotBeGone(t *testing.T) {
	h := newPair(t)
	asked := make(chan bool, 10)
	h.pushes.Answers = func(string) (int, http.Header) {
		asked <- true
		return 410, nil
	}
	address := h.pushes.Subscribe("new")
	if code := h.subscribes("b2", address); code != 200 {
		t.Fatal(code)
	}
	for i := range 3 {
		call, _ := h.call("a1", "b2")
		select {
		case <-asked:
		case <-time.After(5 * time.Second):
			t.Fatalf("call %d: nobody was asked", i)
		}
		h.act("b2", call.ID, "end")
	}
	if code := h.puts("b2", address, true); code != 200 {
		t.Errorf("a kept address: %d", code)
	}
}

func TestTheEndReachesANewAddress(t *testing.T) {
	before := again
	t.Cleanup(func() { again = before })
	again = 20 * time.Millisecond
	h := newHousehold(t, "a1", "b2")
	var asked atomic.Int32
	h.pushes.Answers = func(string) (int, http.Header) {
		if n := asked.Add(1); n == 2 || n == 3 {
			return 410, nil
		}
		return 0, nil
	}
	h.listens("b2")
	call, _ := h.call("a1", "b2")
	h.arrive(call.ID, "b2 ring")
	h.act("a1", call.ID, "end")
	h.arrive(call.ID, "b2 missed")
	time.Sleep(3 * again)
	if n := asked.Load(); n != 4 {
		t.Errorf("asked %d times, want 4", n)
	}
}

// The rest of a request can come later than its beginning.
func TestABrowserIsRevokedInTheMiddleOfARequest(t *testing.T) {
	h := newPair(t)
	begun, rest := make(chan struct{}), make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = &pausing{ReadCloser: r.Body, pause: sync.OnceFunc(func() {
			close(begun)
			<-rest
		})}
		h.handler.ServeHTTP(w, r)
	}))
	defer slow.Close()
	go func() {
		defer close(rest)
		select {
		case <-begun:
			if err := h.store.Revoke(h.who["a1"].Device); err != nil {
				t.Error(err)
			}
		case <-time.After(5 * time.Second):
			t.Error("the server did not read the request")
		}
	}()
	fast := h.url
	h.url = slow.URL
	if view, code := h.call("a1", "b2"); view != nil || code != 410 {
		t.Errorf("a revoked browser calls: %d %+v", code, view)
	}
	h.url = fast
	if view := h.current("b2"); view != nil {
		t.Errorf("it rings: %+v", view)
	}
	h.arrive("")
}

// pausing stops in front of the first byte.
type pausing struct {
	io.ReadCloser
	pause func()
}

func (p *pausing) Read(b []byte) (int, error) {
	p.pause()
	return p.ReadCloser.Read(b)
}

// Whoever announces more than the server wants gets an answer at once, and nobody waits for the rest.
func TestARequestThatIsTooLong(t *testing.T) {
	h := newHousehold(t)
	line, err := net.Dial("tcp", strings.TrimPrefix(h.url, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer line.Close()
	line.SetDeadline(time.Now().Add(5 * time.Second))
	fmt.Fprintf(line, "POST /api/calls HTTP/1.1\r\nHost: neod\r\nContent-Length: 200000\r\n\r\n%s", strings.Repeat(" ", 100_000))
	all, err := io.ReadAll(line)
	if !strings.HasPrefix(string(all), "HTTP/1.1 400 ") || err != nil {
		t.Errorf("%q, %v", all, err)
	}
}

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
