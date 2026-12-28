package server

import (
	"crypto/rand"
	"errors"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/store"
)

var (
	errNoCall    = errors.New("there is no such call for this device")
	errElsewhere = errors.New("this person is in another call")
	errOtherTurn = errors.New("another screen was shown meanwhile")
)

// calls are the calls that ring or run now, each under both of its accounts, so nobody can be in two. They live in
// memory: a restart ends them. What stays of a call is a line in the conversation.
type calls struct {
	media  media.Keys
	mu     sync.Mutex
	active map[string]*call
	last   map[string]*lastCall // by device
}

// lastCall is how the last answered call of a device ended, so a window that misses its call can tell a hang-up from a
// call that broke. A restart forgets it, and a window that finds neither knows enough as well.
type lastCall struct {
	ID          string `json:"id"`
	Page        string `json:"page"` // the window that held it
	Interrupted bool   `json:"interrupted"`
}

type call struct {
	id, room       string
	caller, callee side
	began          time.Time
	answered       time.Time // zero while it rings
	// The last screen that was shown, also after it stopped: what somebody began before it can never win any more.
	show      string
	presenter *side // who shows it now
}

// side is one of the two people. While it rings, only the account of the callee is known.
type side struct {
	account string
	device  store.Session
	page    string    // the window that holds the call
	attempt int       // and which of its attempts to be in a call this is
	there   time.Time // when that window was last connected
	joined  bool      // it got into the LiveKit room at least once
}

func (s *side) take(device store.Session, page string, attempt int) {
	s.device, s.page, s.attempt, s.there = device, page, attempt, time.Now()
}

// of returns the side of a device in this call. Every device of the callee is there while it rings.
func (c *call) of(me store.Session) *side {
	switch {
	case me.Device == c.caller.device.Device:
		return &c.caller
	case me.Device == c.callee.device.Device, c.answered.IsZero() && me.ID == c.callee.account:
		return &c.callee
	}
	return nil
}

// outcome is what becomes of the call when this device ends it.
func (c *call) outcome(me store.Session) string {
	switch {
	case !c.answered.IsZero():
		return "ended"
	case me.ID == c.caller.account:
		return "cancelled"
	}
	return "declined"
}

// callView is a call as one device sees it.
type callView struct {
	ID       string `json:"id"`
	Person   string `json:"person"` // the other account
	Incoming bool   `json:"incoming"`
	Answered bool   `json:"answered"`
	Page     string `json:"page,omitempty"` // the window of this device that holds the call
	Show     string `json:"show"`
	// The account that shows its screen.
	Presenter string `json:"presenter,omitempty"`
}

func (c *call) view(me store.Session) *callView {
	view := callView{ID: c.id, Person: c.callee.account, Answered: !c.answered.IsZero(), Page: c.of(me).page, Show: c.show}
	if c.presenter != nil {
		view.Presenter = c.presenter.account
	}
	if me.ID == c.callee.account {
		view.Person, view.Incoming = c.caller.account, true
	}
	return &view
}

// current returns the call of a device and the one before it, nil if there is none.
func (cs *calls) current(me store.Session) (*callView, *lastCall) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if c := cs.active[me.ID]; c != nil && c.of(me) != nil {
		return c.view(me), cs.last[me.Device]
	}
	return nil, cs.last[me.Device]
}

// windows are the one that asks and the one that held the call as its person saw it. That is none while it rings for
// them. A window counts its attempts to be in a call. A request that comes late does nothing if another window took the
// call meanwhile, or the same one in a later attempt.
type windows struct {
	Page, From string
	Attempt    int
}

func (w windows) know(s *side) bool {
	if s.page == w.Page {
		return w.Attempt >= s.attempt
	}
	return s.page == w.From
}

// find returns a call and the side of a device in it. It needs the lock, like remove.
func (cs *calls) find(id string, me store.Session) (*call, *side, error) {
	if c := cs.active[me.ID]; c != nil && c.id == id {
		if side := c.of(me); side != nil {
			return c, side, nil
		}
	}
	return nil, nil, errNoCall
}

// remove ends a call. Whoever removes it also writes its line, so there is exactly one. interrupted: nobody hung up.
func (cs *calls) remove(c *call, interrupted bool) {
	for _, side := range []side{c.caller, c.callee} {
		delete(cs.active, side.account)
		if !c.answered.IsZero() {
			cs.last[side.device.Device] = &lastCall{c.id, side.page, interrupted}
		}
	}
}

// startCall rings at all devices of a person. No call in the answer means that they are busy.
func (p people) startCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct {
		Account, Page string
		Attempt       int
	}
	if !read(w, r, &body) {
		return
	}
	if !randomID.MatchString(body.Page) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	room, err := p.store.Direct(me.ID, body.Account)
	if err != nil {
		answer(w, nil, err)
		return
	}
	c := &call{id: rand.Text(), room: room, began: time.Now()}
	c.caller.account, c.callee.account = me.ID, body.Account
	c.caller.take(me, body.Page, body.Attempt)

	busy := false
	var left *call
	p.calls.mu.Lock()
	// A window that is in a call does not begin another one. So it gave its earlier attempt up, and the word of it is still
	// on its way, or it never heard that the call began.
	if last := p.calls.active[me.ID]; last != nil {
		if my := last.of(me); my != nil && my.page == body.Page && my.attempt < body.Attempt {
			left = last
			p.calls.remove(left, true)
		}
	}
	mine, theirs := p.calls.active[me.ID], p.calls.active[body.Account]
	switch {
	case mine != nil && mine == theirs && mine.answered.IsZero() && mine.callee.account == me.ID:
		// Both pressed the button at the same time, so they want to talk.
		c = mine
		c.callee.take(me, body.Page, body.Attempt)
		c.answered = time.Now()
	case mine != nil:
		err = errElsewhere
	case theirs != nil:
		busy = true
	default:
		p.calls.active[me.ID], p.calls.active[body.Account] = c, c
		go p.watch(c)
	}
	view := c.view(me)
	p.calls.mu.Unlock()

	if left != nil {
		p.record(left, left.outcome(me))
	}
	switch {
	case err != nil:
		answer(w, nil, err)
	case busy:
		p.record(c, "busy")
		answer(w, nil, nil)
	default:
		p.tell(c)
		answer(w, view, nil)
	}
}

// answerCall lets the first device win. The same window may repeat the request.
func (p people) answerCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	p.inCall(w, r, me, func(c *call, my *side, asks windows) (any, error) {
		if my != &c.callee || !c.answered.IsZero() && my.page != asks.Page {
			return nil, errNoCall
		}
		my.take(me, asks.Page, asks.Attempt)
		if c.answered.IsZero() {
			c.answered = time.Now()
		}
		return struct{}{}, nil
	})
}

// joinCall gives the call to the window that asks, and once somebody answered lets it into the LiveKit room.
func (p people) joinCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	p.inCall(w, r, me, func(c *call, my *side, asks windows) (any, error) {
		if c.answered.IsZero() && my == &c.callee {
			return nil, errNoCall
		}
		if my.page != asks.Page && c.presenter == my {
			c.presenter = nil // the other window was showing
		}
		my.take(me, asks.Page, asks.Attempt)
		if c.answered.IsZero() {
			return struct{}{}, nil
		}
		my.joined = true
		grant, err := p.calls.media.Grant(c.id, me.Device, me.Name)
		return map[string]string{"grant": grant}, err
	})
}

func (p people) inCall(w http.ResponseWriter, r *http.Request, me store.Session,
	act func(c *call, my *side, asks windows) (any, error)) {
	var body windows
	if !read(w, r, &body) {
		return
	}
	if !randomID.MatchString(body.Page) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	p.calls.mu.Lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	if err == nil && !body.know(my) {
		err = errNoCall
	}
	var result any
	if err == nil {
		result, err = act(c, my, body)
	}
	p.calls.mu.Unlock()
	if err == nil {
		p.tell(c)
	}
	answer(w, result, err)
}

// showScreen decides whose turn it is. A page asks after its person chose a window and before it shows it. From is the
// screen that this person saw last, or that nobody showed one yet: if another one began meanwhile, that one wins. To is the
// new one, and nothing if this page stops the screen From.
func (p people) showScreen(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct{ Page, From, To string }
	if !read(w, r, &body) {
		return
	}
	if body.To != "" && !randomID.MatchString(body.To) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	p.calls.mu.Lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	if err == nil && (c.answered.IsZero() || my.page != body.Page) {
		err = errNoCall
	}
	switch {
	case err != nil:
	case body.To == "":
		if c.presenter == my && c.show == body.From {
			c.presenter = nil
		}
	case c.show == body.To && c.presenter == my: // the answer got lost
	case c.show == body.From && c.show != body.To:
		c.show, c.presenter = body.To, my
	default:
		err = errOtherTurn
	}
	p.calls.mu.Unlock()
	if err == nil {
		p.tell(c)
	}
	answer(w, struct{}{}, err)
}

// endCall cancels, declines or hangs up, whatever the moment makes of it. A call that is over stays over, and one that
// another window took meanwhile goes on. If a window failed, nobody asked for the end, so the call goes on as well while
// the one that held it before is open.
func (p people) endCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct {
		windows
		Failed bool
	}
	if !read(w, r, &body) {
		return
	}
	p.calls.mu.Lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	if err == nil && !body.know(my) && !(body.Failed && my.page != body.Page && !p.hub.shows(my.page)) {
		err = errNoCall
	}
	if err == nil {
		p.calls.remove(c, body.Failed)
	}
	p.calls.mu.Unlock()
	if err == nil {
		p.record(c, c.outcome(me))
	}
	answer(w, struct{}{}, nil)
}

// watch ends a call that nobody answers, or that a side left without a word.
func (p people) watch(c *call) {
	for range time.Tick(p.pace.check) {
		p.calls.mu.Lock()
		if p.calls.active[c.caller.account] != c {
			p.calls.mu.Unlock()
			return
		}
		outcome := ""
		if c.answered.IsZero() && time.Since(c.began) > p.pace.ring {
			outcome = "missed"
		}
		for _, side := range []*side{&c.caller, &c.callee} {
			if p.hub.shows(side.page) {
				side.there = time.Now()
			} else if !c.answered.IsZero() && time.Since(side.there) > p.pace.miss {
				outcome = "ended"
			}
			// Perhaps nobody answers the browser's question about the microphone.
			if !c.answered.IsZero() && !side.joined && time.Since(c.answered) > p.pace.miss {
				outcome = "ended"
			}
		}
		if outcome != "" {
			p.calls.remove(c, true)
		}
		p.calls.mu.Unlock()
		if outcome != "" {
			p.record(c, outcome)
			return
		}
	}
}

// record writes the line of a call into the conversation, in the name of the caller. The call was removed before, so
// nobody else touches it.
func (p people) record(c *call, outcome string) {
	seconds := 0
	if !c.answered.IsZero() {
		seconds = int(time.Since(c.answered).Seconds())
	}
	if err := p.store.Record(c.room, c.caller.device, c.id, outcome, seconds); err != nil {
		log.Printf("call: %v", err)
	}
	p.tell(c)
}

func (p people) tell(c *call) {
	p.hub.tell(func(account string) bool { return account == c.caller.account || account == c.callee.account })
}
