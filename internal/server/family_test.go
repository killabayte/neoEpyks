package server

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// family is a household with one group.
type family struct {
	*household
	room string
}

func newFamily(t *testing.T, livekit string, names ...string) *family {
	t.Helper()
	h := newHouseholdAt(t, livekit, names...)
	f := &family{h, strings.Repeat("0f", 16)}
	var others []string
	for _, name := range names[1:] {
		others = append(others, h.who[name].ID)
	}
	if _, err := h.store.Group(f.room, h.who[names[0]].ID, "", others); err != nil {
		t.Fatal(err)
	}
	return f
}

// ring calls the group, or comes into its call. The attempts of a page count up by themselves.
func (f *family) ring(name string, more map[string]any) (*callView, int) {
	f.t.Helper()
	body := map[string]any{"room": f.room}
	for key, value := range more {
		body[key] = value
	}
	var view *callView
	code := f.ask(name, "POST", "/api/calls", body, &view)
	return view, code
}

// state tells who is in the call and for whom it rings, as this person sees it, and whether anybody has answered.
func (f *family) state(name string) string {
	f.t.Helper()
	view := f.current(name)
	if view == nil {
		return ""
	}
	var parts []string
	for _, person := range view.People {
		i := slices.IndexFunc(f.names(), func(name string) bool { return f.who[name].ID == person.ID })
		part := f.names()[i]
		if person.Participant == "" {
			part += "?"
		}
		parts = append(parts, part)
	}
	slices.Sort(parts)
	if view.Answered {
		parts = append(parts, "talk")
	}
	if view.Rings {
		parts = append(parts, "rings here")
	}
	return strings.Join(parts, " ")
}

func (f *family) names() (names []string) {
	for name := range f.who {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// running is the call that the contacts of a person show.
func (f *family) running(name string) string {
	f.t.Helper()
	var home struct{ People []entry }
	f.ask(name, "GET", "/api/home", nil, &home)
	for _, contact := range home.People {
		if contact.ID == f.room && contact.Call != nil {
			return contact.Call.ID + fmt.Sprint(" ", len(contact.Call.People))
		}
	}
	return ""
}

func (f *family) line() string {
	events, _ := f.store.Events(f.room, f.who["a1"].ID, -1)
	var lines []string
	for _, event := range events {
		lines = append(lines, event.Call)
	}
	return strings.Join(lines, " ")
}

func (f *family) is(want map[string]string) {
	f.t.Helper()
	for name, state := range want {
		if got := f.state(name); got != state {
			f.t.Errorf("%s sees %q, want %q", name, got, state)
		}
	}
}

func TestAFamilyCall(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	f.join("e4", "")
	call, code := f.ring("a1", nil)
	if code != 200 || call == nil || call.Contact != f.room || call.Caller != f.who["a1"].ID || call.Answered || call.Rings {
		t.Fatalf("calling: %d, %+v", code, call)
	}
	f.is(map[string]string{"a1": "a1 b2? c3?", "b2": "a1 b2? c3? rings here", "c3": "a1 b2? c3? rings here", "e4": ""})
	if _, code := f.ring("e4", nil); code != 404 {
		t.Errorf("a stranger comes in: %d", code)
	}
	if code := f.act("b2", call.ID, "join"); code != 404 {
		t.Errorf("in without an answer: %d", code)
	}

	// The first answer starts the talk, and it goes on ringing for the third.
	f.act("b2", call.ID, "answer")
	f.is(map[string]string{"a1": "a1 b2 c3? talk", "b2": "a1 b2 c3? talk", "c3": "a1 b2 c3? talk rings here"})
	if code := f.act("c3", call.ID, "join"); code != 404 {
		t.Errorf("in without an answer while others talk: %d", code)
	}
	f.act("c3", call.ID, "answer")
	f.is(map[string]string{"a1": "a1 b2 c3 talk", "c3": "a1 b2 c3 talk"})

	// Whoever began it is nobody special any more.
	f.act("a1", call.ID, "end")
	f.is(map[string]string{"a1": "", "b2": "b2 c3 talk", "c3": "b2 c3 talk"})
	if got, want := f.running("a1"), call.ID+" 2"; got != want {
		t.Errorf("a1 can come into %q, want %q", got, want)
	}
	if got := f.running("e4"); got != "" {
		t.Errorf("a stranger learns of %q", got)
	}
	if code := f.act("a1", call.ID, "join"); code != 404 {
		t.Errorf("back without asking: %d", code)
	}
	if last := f.last("a1"); last == nil || last.ID != call.ID || last.Interrupted {
		t.Errorf("a1 hung up: %+v", last)
	}
	again, code := f.ring("a1", map[string]any{"call": call.ID, "attempt": 1})
	if code != 200 || again == nil || again.ID != call.ID || !again.Answered || again.Rings {
		t.Fatalf("back: %d, %+v", code, again)
	}
	f.is(map[string]string{"a1": "a1 b2 c3 talk", "b2": "a1 b2 c3 talk"})

	// What the window said before it left comes late.
	f.ask("a1", "POST", "/api/calls/"+call.ID+"/end", map[string]any{"attempt": 0}, nil)
	if code := f.ask("a1", "POST", "/api/calls/"+call.ID+"/join", map[string]any{"attempt": 0}, nil); code != 404 {
		t.Errorf("an old attempt gets in: %d", code)
	}
	show := map[string]any{"from": "", "to": strings.Repeat("01", 16), "attempt": 0}
	if code := f.ask("a1", "POST", "/api/calls/"+call.ID+"/show", show, nil); code != 404 {
		t.Errorf("an old attempt shows a screen: %d", code)
	}
	f.is(map[string]string{"b2": "a1 b2 c3 talk"})

	f.act("b2", call.ID, "end")
	f.is(map[string]string{"a1": "a1 c3 talk", "b2": ""})
	if f.line() != "" {
		t.Errorf("%q although they still talk", f.line())
	}
	f.act("c3", call.ID, "end")
	f.is(map[string]string{"a1": "", "c3": ""})
	if last := f.last("a1"); last == nil || last.Interrupted {
		t.Errorf("the other hung up: %+v", last)
	}
	if f.line() != "ended" || f.running("a1") != "" {
		t.Errorf("%q, %q", f.line(), f.running("a1"))
	}
	for name := range f.who {
		if got := f.unread(name, "a1") + max(0, f.unreadGroup(name)); name != "a1" && got != 0 {
			t.Errorf("a call of the group is news for %s", name)
		}
	}
	// Too late for this call, and it does not begin another one.
	if view, code := f.ring("b2", map[string]any{"call": call.ID, "attempt": 2}); code != 200 || view != nil {
		t.Errorf("into a call that is over: %d, %+v", code, view)
	}
	f.is(map[string]string{"a1": "", "b2": ""})
	// Neither does it lead into the next call.
	next, _ := f.ring("a1", nil)
	if view, code := f.ring("b2", map[string]any{"call": call.ID, "attempt": 3}); code != 200 || view != nil {
		t.Errorf("into another call: %d, %+v", code, view)
	}
	f.is(map[string]string{"a1": "a1 b2? c3?", "b2": "a1 b2? c3? rings here"})
	f.act("a1", next.ID, "end")
}

func (f *family) unreadGroup(name string) int {
	contacts, _ := f.store.Contacts(f.who[name].ID)
	for _, contact := range contacts {
		if contact.ID == f.room {
			return contact.Unread
		}
	}
	return -1
}

func TestHowAFamilyCallBeginsAndEnds(t *testing.T) {
	for what, c := range map[string]struct {
		do   func(f *family, id string)
		want string // the line, none if the call goes on
	}{
		"the caller gives up": {func(f *family, id string) { f.act("a1", id, "end") }, "cancelled"},
		"one declines":        {func(f *family, id string) { f.act("b2", id, "end") }, ""},
		"all decline":         {func(f *family, id string) { f.act("b2", id, "end"); f.act("c3", id, "end") }, "missed"},
		"everybody leaves while it rings for the third": {func(f *family, id string) {
			f.act("b2", id, "answer")
			f.act("a1", id, "end")
			if got := f.state("b2"); got != "b2 c3? talk" {
				f.t.Errorf("b2 waits: %q", got)
			}
			f.act("b2", id, "end")
		}, "ended"},
		"the third answers after the caller left": {func(f *family, id string) {
			f.act("b2", id, "answer")
			f.act("a1", id, "end")
			f.act("c3", id, "answer")
			if got := f.state("c3"); got != "b2 c3 talk" {
				f.t.Errorf("c3 sees %q", got)
			}
		}, ""},
		"the third declines after the caller left": {func(f *family, id string) {
			f.act("b2", id, "answer")
			f.act("a1", id, "end")
			f.act("c3", id, "end")
		}, "ended"},
		"whoever declined comes in after all": {func(f *family, id string) {
			f.act("b2", id, "end")
			if view, _ := f.ring("b2", map[string]any{"call": id, "attempt": 1}); view == nil || !view.Answered {
				f.t.Errorf("b2 comes in: %+v", view)
			}
			if got := f.state("a1"); got != "a1 b2 c3? talk" {
				f.t.Errorf("a1 sees %q", got)
			}
		}, ""},
		"the caller calls again": { // the first answer got lost
			func(f *family, id string) {
				if view, _ := f.ring("a1", map[string]any{"attempt": 1}); view == nil || view.ID != id || view.Answered {
					f.t.Errorf("a1 answers the own call: %+v", view)
				}
				f.ask("a1", "POST", "/api/calls/"+id+"/end", map[string]any{"attempt": 1}, nil)
			}, "cancelled"},
		"two call at once": {func(f *family, id string) {
			if view, _ := f.ring("c3", nil); view == nil || view.ID != id || !view.Answered {
				f.t.Errorf("c3 calls as well: %+v", view)
			}
		}, ""},
	} {
		t.Run(what, func(t *testing.T) {
			f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
			call, _ := f.ring("a1", nil)
			c.do(f, call.ID)
			if got := f.line(); got != c.want {
				t.Errorf("the line is %q, want %q", got, c.want)
			}
			if over := f.running("a1") == ""; over != (c.want != "") {
				t.Errorf("over: %v", over)
			}
			if c.want == "" {
				return
			}
			for _, name := range f.names() { // everybody is free again
				if got := f.state(name); got != "" {
					t.Errorf("%s still sees %q", name, got)
				}
			}
			if view, code := f.ring("c3", nil); code != 200 || view == nil || view.ID == call.ID {
				t.Errorf("the next call: %d, %+v", code, view)
			}
		})
	}
}

func TestSomebodyInTheFamilyIsBusy(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	f.join("e4", "")
	pair, _ := f.call("c3", "e4")
	f.act("e4", pair.ID, "answer")
	call, _ := f.ring("a1", nil)
	f.is(map[string]string{"a1": "a1 b2?"})
	if seen := f.current("c3"); seen == nil || seen.ID != pair.ID {
		t.Errorf("c3 is thrown out of the other call: %+v", seen)
	}
	f.act("b2", call.ID, "answer")
	if _, code := f.ring("c3", map[string]any{"call": call.ID, "page": pageOf("dd")}); code != 409 {
		t.Errorf("in two calls: %d", code)
	}
	if view, _ := f.call("e4", "a1"); view != nil {
		t.Error("a1 is free for a direct call")
	}
	f.act("c3", pair.ID, "end")
	f.is(map[string]string{"a1": "a1 b2 talk", "c3": ""}) // it does not ring now
	if view, _ := f.ring("c3", map[string]any{"call": call.ID}); view == nil {
		t.Error("c3 cannot come in")
	}
	f.is(map[string]string{"a1": "a1 b2 c3 talk"})
	for _, name := range f.names() {
		f.act(name, call.ID, "end")
	}

	// Nobody can answer.
	one, _ := f.call("b2", "c3")
	if view, code := f.ring("a1", nil); code != 200 || view != nil {
		t.Errorf("everybody is busy: %d, %+v", code, view)
	}
	if got := f.line(); got != "ended busy" {
		t.Errorf("the lines are %q", got)
	}
	f.act("b2", one.ID, "end")
	if view, _ := f.ring("a1", nil); view == nil {
		t.Error("still busy")
	}
}

func TestTwoDevicesInAFamilyCall(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	f.join("d5", f.who["b2"].ID)
	call, _ := f.ring("a1", nil)
	if f.act("d5", call.ID, "answer") != 200 || f.act("b2", call.ID, "answer") != 404 {
		t.Error("the first device does not win")
	}
	if seen := f.current("b2"); seen != nil {
		t.Errorf("it still rings on the other device: %+v", seen)
	}
	if f.act("b2", call.ID, "end"); f.current("d5") == nil {
		t.Error("the other device hangs up")
	}
	if _, code := f.ring("b2", map[string]any{"call": call.ID}); code != 409 {
		t.Errorf("one person twice: %d", code)
	}
	f.act("d5", call.ID, "end")
	if view, _ := f.ring("b2", map[string]any{"call": call.ID, "attempt": 1}); view == nil {
		t.Error("the other device cannot come in after that")
	}
}

// The ringing ends for everybody at the same time, those who talk go on, and a lost window has time to come back.
func TestTimesInAFamilyCall(t *testing.T) {
	hurry(t, pace{50 * time.Millisecond, time.Second, 300 * time.Millisecond, 400 * time.Millisecond, 10 * time.Millisecond})
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	lines := map[string]*websocket.Conn{}
	for _, name := range f.names() {
		lines[name] = listen(f.open(name, pageOf(name)))
	}
	call, _ := f.ring("a1", nil)
	eventually(t, "nobody answered", func() bool { return f.line() == "missed" })
	if last := f.last("a1"); last != nil {
		t.Errorf("nobody answered: %+v", last)
	}

	call, _ = f.ring("a1", nil)
	f.act("b2", call.ID, "answer")
	f.act("a1", call.ID, "join")
	f.act("b2", call.ID, "join")
	eventually(t, "it stops ringing for the third", func() bool { return f.state("a1") == "a1 b2 talk" && f.state("c3") == "" })
	if code := f.act("c3", call.ID, "answer"); code != 404 {
		t.Errorf("answered too late: %d", code)
	}
	time.Sleep(500 * time.Millisecond)
	// Whoever comes in now has the same time to get into the room as the first ones.
	f.ring("c3", map[string]any{"call": call.ID})
	time.Sleep(200 * time.Millisecond)
	f.is(map[string]string{"a1": "a1 b2 c3 talk"})
	f.act("c3", call.ID, "join")
	time.Sleep(500 * time.Millisecond)
	f.is(map[string]string{"a1": "a1 b2 c3 talk"})

	lines["a1"].CloseNow() // the caller comes back in time
	time.Sleep(200 * time.Millisecond)
	f.is(map[string]string{"b2": "a1 b2 c3 talk"})
	lines["a1"] = listen(f.open("a1", pageOf("a1")))
	time.Sleep(500 * time.Millisecond)
	f.is(map[string]string{"b2": "a1 b2 c3 talk"})
	lines["a1"].CloseNow() // and now not
	eventually(t, "the others go on", func() bool { return f.state("b2") == "b2 c3 talk" })
	if last := f.last("a1"); last == nil || !last.Interrupted {
		t.Errorf("a1 did not hang up: %+v", last)
	}
	// Somebody who never gets into the room does not hold it up.
	f.ring("a1", map[string]any{"call": call.ID, "attempt": 1})
	listen(f.open("a1", pageOf("a1")))
	eventually(t, "a1 never joined", func() bool { return f.state("b2") == "b2 c3 talk" })
	if f.line() != "missed" {
		t.Errorf("the lines are %q", f.line())
	}
	lines["c3"].CloseNow()
	eventually(t, "nobody is left to talk to", func() bool { return f.state("b2") == "" && f.line() == "missed ended" })
	if last := f.last("b2"); last == nil || !last.Interrupted {
		t.Errorf("nobody hung up: %+v", last)
	}

	// Only the ringing is over for somebody who waits alone.
	call, _ = f.ring("a1", map[string]any{"attempt": 2})
	f.act("b2", call.ID, "answer")
	f.act("b2", call.ID, "join")
	f.ask("a1", "POST", "/api/calls/"+call.ID+"/end", map[string]any{"attempt": 2}, nil)
	f.is(map[string]string{"b2": "b2 c3? talk"})
	eventually(t, "nobody comes", func() bool { return f.state("b2") == "" })
	if last := f.last("b2"); last == nil || last.ID != call.ID || last.Interrupted {
		t.Errorf("nothing broke: %+v", last)
	}
}

// Somebody comes in, leaves again and stays out, whatever arrives late.
func TestALateRequestToComeIn(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	call, _ := f.ring("a1", nil)
	f.act("b2", call.ID, "answer")
	f.act("c3", call.ID, "end")
	in := func(attempt int) *callView {
		view, code := f.ring("c3", map[string]any{"call": call.ID, "attempt": attempt})
		if code != 200 {
			t.Errorf("attempt %d: %d", attempt, code)
		}
		return view
	}
	if in(2) == nil {
		t.Fatal("c3 does not come in")
	}
	f.ask("c3", "POST", "/api/calls/"+call.ID+"/end", map[string]any{"attempt": 2}, nil)
	for _, attempt := range []int{1, 2} {
		if view := in(attempt); view != nil || f.state("a1") != "a1 b2 talk" {
			t.Errorf("attempt %d: %+v, a1 sees %q", attempt, view, f.state("a1"))
		}
	}
	// Neither does an earlier press on the green button that did not name the call.
	if view, _ := f.ring("c3", map[string]any{"attempt": 1}); view != nil {
		t.Errorf("in after all: %+v", view)
	}
	if in(3) == nil || f.state("a1") != "a1 b2 c3 talk" {
		t.Errorf("c3 does not come in again: %q", f.state("a1"))
	}
}

// Somebody wants to come in and hangs up at once, and the word of that is faster. It is no answer to the one who calls.
func TestARequestToComeInThatWasGivenUp(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	call, _ := f.ring("a1", nil)
	f.act("b2", call.ID, "end")
	for _, attempt := range []int{5, 3} { // the second one took a long way
		f.ask("b2", "POST", "/api/calls/"+call.ID+"/end", map[string]any{"attempt": attempt}, nil)
	}
	for _, attempt := range []int{5, 4} {
		if view, code := f.ring("b2", map[string]any{"call": call.ID, "attempt": attempt}); view != nil || code != 200 {
			t.Errorf("attempt %d: %d, %+v", attempt, code, view)
		}
	}
	f.is(map[string]string{"a1": "a1 c3?", "b2": "", "c3": "a1 c3? rings here"})
	f.act("c3", call.ID, "end")
	if got := f.line(); got != "missed" {
		t.Errorf("the line says %q", got)
	}

	// It says nothing about the next call.
	call, _ = f.ring("a1", nil)
	f.act("b2", call.ID, "end")
	if view, _ := f.ring("b2", map[string]any{"call": call.ID, "attempt": 1}); view == nil {
		t.Error("b2 does not come into the next call")
	}
}

// Nobody looks at the clock here but the requests themselves.
func TestAwayForTooLong(t *testing.T) {
	hurry(t, pace{time.Hour, time.Hour, time.Hour, 300 * time.Millisecond, time.Hour})
	livekit := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer livekit.Close()
	for _, first := range []string{"the grant", "the page"} {
		t.Run(first, func(t *testing.T) {
			f := newFamily(t, livekit.URL, "a1", "b2", "c3")
			lines, grants := map[string]*websocket.Conn{}, map[string]string{}
			call, _ := f.ring("a1", nil)
			for _, name := range f.names() {
				lines[name] = listen(f.open(name, pageOf(name)))
				f.act(name, call.ID, "answer")
			}
			for _, name := range f.names() {
				grants[name] = f.grant(name, call.ID)
			}
			time.Sleep(400 * time.Millisecond)
			// They were connected all the time, so the absence begins now.
			lines["c3"].CloseNow()
			time.Sleep(100 * time.Millisecond)
			f.is(map[string]string{"a1": "a1 b2 c3 talk"})
			time.Sleep(300 * time.Millisecond)
			if first == "the page" {
				listen(f.open("c3", pageOf("c3")))
			}
			if code := f.enter("c3", grants["c3"]); code != 403 {
				t.Errorf("the grant still opens: %d", code)
			}
			if code := f.enter("a1", grants["a1"]); code != 200 {
				t.Errorf("a1 is out: %d", code)
			}
			f.is(map[string]string{"a1": "a1 b2 talk", "c3": ""})
		})
	}
}

// The same window comes in again without a word about its earlier stay. It has to get into the room anew.
func TestANewPlaceHasItsOwnTime(t *testing.T) {
	hurry(t, pace{time.Hour, time.Hour, time.Hour, 400 * time.Millisecond, 10 * time.Millisecond})
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	call, _ := f.ring("a1", nil)
	for _, name := range f.names() {
		listen(f.open(name, pageOf(name)))
		f.act(name, call.ID, "answer")
	}
	f.act("a1", call.ID, "join")
	f.act("b2", call.ID, "join")
	time.Sleep(250 * time.Millisecond)
	f.ring("c3", map[string]any{"attempt": 1})
	time.Sleep(250 * time.Millisecond) // the time of the first place is over
	f.is(map[string]string{"a1": "a1 b2 c3 talk"})
	f.ask("c3", "POST", "/api/calls/"+call.ID+"/join", map[string]any{"attempt": 1}, nil)
	time.Sleep(500 * time.Millisecond)
	f.is(map[string]string{"a1": "a1 b2 c3 talk"})
	f.ring("c3", map[string]any{"attempt": 2}) // and now it does not get in
	eventually(t, "c3 is out", func() bool { return f.state("a1") == "a1 b2 talk" })
}

func TestAPresenterLeavesAFamilyCall(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	call, _ := f.ring("a1", nil)
	f.act("b2", call.ID, "answer")
	screen := func(n int) string { return fmt.Sprintf("%032x", n) }
	show := func(name string, from, to string, attempt int) int {
		return f.ask(name, "POST", "/api/calls/"+call.ID+"/show", map[string]any{"from": from, "to": to, "attempt": attempt}, nil)
	}
	if code := show("c3", "", screen(1), 0); code != 404 {
		t.Errorf("it still rings for c3: %d", code)
	}
	f.act("c3", call.ID, "answer")
	is := func(name, id, presenter string) {
		t.Helper()
		if seen := f.current(name); seen.Show != id || seen.Presenter != f.who[presenter].ID {
			t.Errorf("%s sees %.4s of %s", name, seen.Show, seen.Presenter)
		}
	}
	show("b2", "", screen(1), 0)
	f.act("a1", call.ID, "end") // somebody else leaves, the screen stays
	is("c3", screen(1), "b2")
	f.act("a1", call.ID, "end")
	f.ring("a1", map[string]any{"attempt": 1})
	is("a1", screen(1), "b2")
	f.act("b2", call.ID, "end")
	is("c3", screen(1), "")
	f.ring("b2", map[string]any{"attempt": 1})
	if code := show("b2", screen(1), screen(2), 0); code != 404 {
		t.Errorf("a late request of the window that left: %d", code)
	}
	is("c3", screen(1), "")
	if code := show("b2", screen(1), screen(2), 1); code != 200 {
		t.Errorf("a new screen: %d", code)
	}
	is("c3", screen(2), "b2")
}

// enter asks for the way to LiveKit.
func (f *family) enter(name, grant string) int {
	f.t.Helper()
	r, _ := http.NewRequest("GET", f.url+"/rtc/v1?access_token="+grant, nil)
	r.Header.Set("Cookie", sessionCookie+"="+strings.Repeat(name, 32))
	response, err := http.DefaultClient.Do(r)
	if err != nil {
		f.t.Fatal(err)
	}
	response.Body.Close()
	return response.StatusCode
}

// Whoever is out of the call is thrown out of the LiveKit room and does not come back with an old grant.
func TestAnOldGrantDoesNotCount(t *testing.T) {
	var mu sync.Mutex
	removed := map[string]int{}
	livekit := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/twirp/") {
			return // it lets everybody in
		}
		var body struct{ Room, Identity string }
		json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		defer mu.Unlock()
		if removed[body.Room+" "+body.Identity]++; r.URL.Path != "/twirp/livekit.RoomService/RemoveParticipant" || r.Header.Get("Authorization") == "" {
			t.Errorf("LiveKit is asked for %s", r.URL.Path)
		}
	}))
	defer livekit.Close()
	f := newFamily(t, livekit.URL, "a1", "b2", "c3")
	call, _ := f.ring("a1", nil)
	f.act("b2", call.ID, "answer")
	f.act("c3", call.ID, "answer")
	participant := func(name string) string {
		for _, person := range f.current("a1").People {
			if person.ID == f.who[name].ID {
				return person.Participant
			}
		}
		return ""
	}
	gone := func(participant string) {
		t.Helper()
		eventually(t, "LiveKit is asked to remove them", func() bool {
			mu.Lock()
			defer mu.Unlock()
			return removed[call.ID+" "+participant] > 0
		})
	}

	f.join("d5", f.who["b2"].ID)
	first, before := f.grant("b2", call.ID), participant("b2")
	if f.enter("d5", first) != 403 {
		t.Error("a grant opens on another device of its person")
	}
	if again := f.grant("b2", call.ID); f.enter("b2", first) != 200 || f.enter("b2", again) != 200 || participant("b2") != before {
		t.Error("asking twice makes another participant")
	}
	if f.enter("c3", first) != 403 {
		t.Error("somebody else's grant opens")
	}
	f.act("b2", call.ID, "end")
	if f.enter("b2", first) != 403 {
		t.Error("a grant opens after its person hung up")
	}
	gone(before)

	f.ring("b2", map[string]any{"attempt": 1})
	var in struct{ Grant string }
	f.ask("b2", "POST", "/api/calls/"+call.ID+"/join", map[string]any{"attempt": 1}, &in)
	after := participant("b2")
	if after == before || after == "" || f.enter("b2", in.Grant) != 200 || f.enter("b2", first) != 403 {
		t.Errorf("back as %q after %q", after, before)
	}
	// Another window takes the place, and the one before is out.
	f.ask("b2", "POST", "/api/calls/"+call.ID+"/join", map[string]any{"page": pageOf("ff"), "from": f.place("b2")}, nil)
	if f.enter("b2", in.Grant) != 403 {
		t.Error("the grant of the window before still opens")
	}
	gone(after)
	mu.Lock()
	defer mu.Unlock()
	if len(removed) != 2 {
		t.Errorf("LiveKit was asked to remove %v", removed)
	}
}

// A window loses its place while LiveKit has not answered it yet, or when it is connected already.
func TestAConnectionEndsWithThePlace(t *testing.T) {
	reached, ended := make(chan string, 9), make(chan string, 9)
	var mu sync.Mutex
	var asked []string
	livekit := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/twirp/") {
			mu.Lock()
			defer mu.Unlock()
			if asked = append(asked, r.URL.Path); len(asked) == 2 {
				w.WriteHeader(http.StatusInternalServerError)
			}
			return
		}
		if r.URL.Path == "/rtc" {
			line, err := websocket.Accept(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			reached <- "connected"
			line.Read(context.Background())
		} else {
			reached <- "waits"
			<-r.Context().Done()
		}
		ended <- r.URL.Path
	}))
	defer livekit.Close()
	defer livekit.CloseClientConnections()
	f := newFamily(t, livekit.URL, "a1", "b2", "c3")
	call, _ := f.ring("a1", nil)
	f.act("a1", call.ID, "end") // LiveKit never heard of anybody here
	call, _ = f.ring("a1", nil)
	f.act("b2", call.ID, "answer")
	f.act("c3", call.ID, "answer")
	grant := f.grant("b2", call.ID)
	for _, path := range []string{"/rtc", "/rtc/v1"} {
		go func() {
			line, _, err := websocket.Dial(t.Context(), f.url+path+"?access_token="+grant, &websocket.DialOptions{
				HTTPHeader: http.Header{"Cookie": {sessionCookie + "=" + strings.Repeat("b2", 32)}}})
			if err == nil {
				line.Read(t.Context())
			}
		}()
		<-reached
	}
	select {
	case path := <-ended:
		t.Fatalf("%s ended too early", path)
	case <-time.After(100 * time.Millisecond):
	}
	f.act("b2", call.ID, "end")
	for range 2 {
		select {
		case <-ended:
		case <-time.After(5 * time.Second):
			t.Fatal("a connection outlasts the place")
		}
	}
	// LiveKit has to say after that that nobody is left, so an error is not the last word.
	times := func() int {
		mu.Lock()
		defer mu.Unlock()
		return len(asked)
	}
	eventually(t, "it is asked again after an error", func() bool { return times() == 3 })
}

// Two pages that have lost neod can still talk to each other, so the end of the call is no reason to give up.
func TestEverybodyLeavesLiveKitAfterTheCall(t *testing.T) {
	var mu sync.Mutex
	failed, gone, now, most := 0, map[string]int{}, 0, 0
	livekit := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Room, Identity string }
		json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		now++
		// Everybody asks twice on the own account. What comes after that waits in a row.
		if late := failed >= 6; late {
			most = max(most, now)
		}
		mu.Unlock()
		time.Sleep(20 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		now--
		if failed < 7 {
			failed++
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		gone[body.Room+" "+body.Identity]++
	}))
	defer livekit.Close()
	f := newFamily(t, livekit.URL, "a1", "b2", "c3")
	call, _ := f.ring("a1", nil)
	f.act("b2", call.ID, "answer")
	f.act("c3", call.ID, "answer")
	want := map[string]int{}
	for _, name := range f.names() {
		f.grant(name, call.ID)
		want[call.ID+" "+f.place(name)] = 1
	}
	for _, name := range f.names() {
		f.act(name, call.ID, "end")
	}
	f.is(map[string]string{"a1": "", "b2": "", "c3": ""})
	eventually(t, "LiveKit says that all are gone", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(gone) == 3
	})
	time.Sleep(1200 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if !maps.Equal(gone, want) || most != 1 {
		t.Errorf("gone %v, want %v, %d at the same time", gone, want, most)
	}
}

func TestAnswersRaceTheEndOfAFamilyCall(t *testing.T) {
	f := newFamily(t, "http://127.0.0.1:1", "a1", "b2", "c3")
	for i := range 60 {
		call, _ := f.ring("a1", nil)
		if call == nil {
			t.Fatalf("round %d: somebody is still busy", i)
		}
		var all sync.WaitGroup
		for name, what := range map[string]string{"b2": "answer", "c3": "answer", "a1": "end"} {
			all.Go(func() {
				time.Sleep(time.Duration(i%5) * 100 * time.Microsecond)
				f.act(name, call.ID, what)
			})
		}
		all.Wait()
		for _, name := range []string{"b2", "c3"} {
			f.act(name, call.ID, "end")
		}
		if events, _ := f.store.Events(f.room, f.who["a1"].ID, int64(i)); len(events) != 1 || events[0].ID != call.ID {
			t.Fatalf("round %d left %+v", i, events)
		}
		f.is(map[string]string{"a1": "", "b2": "", "c3": ""})
	}
}
