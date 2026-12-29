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

// calls are the calls that ring or run now. Nobody is in two of them. They live in memory: a restart ends them. What stays
// of a call is a line in the conversation.
type calls struct {
	media  media.Server
	mu     sync.Mutex
	rooms  map[string]*call     // the one call of a conversation
	active map[string]*call     // the call that rings for an account, or that it is in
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
	id, room string
	group    bool
	caller   store.Session // began it, and can leave it like everybody else
	sides    []*side       // everybody in the conversation
	began    time.Time
	answered time.Time // zero until the first one answers
	// The last screen that was shown, also after it stopped: what somebody began before it can never win any more.
	show      string
	presenter *side // who shows it now
}

type state int

const (
	out   state = iota // was in another call, declined, missed it or left
	rings              // on all devices
	in                 // one window has the place, also while it connects or comes back
)

// side is one person in a call. What follows the state belongs to the window that has the place.
type side struct {
	account string
	state   state
	device  store.Session
	page    string
	attempt int       // which of its attempts to be in a call this is
	since   time.Time // when this person came in
	there   time.Time // when the window was last connected
	joined  bool      // this person got into the LiveKit room at least once
	// The name of the window in the LiveKit room. In a group nobody has the same one twice: whoever left may not come back
	// with an old grant, and to throw out the one who left must not hit the one who came again.
	participant string
}

func (c *call) side(account string) *side {
	for _, s := range c.sides {
		if s.account == account {
			return s
		}
	}
	return nil
}

// of returns the side of a device in this call. While it rings, that is every device of the person.
func (c *call) of(me store.Session) *side {
	if s := c.side(me.ID); s != nil && (s.state == rings || s.state == in && s.device.Device == me.Device) {
		return s
	}
	return nil
}

// outcome is what becomes of a call that is over because this person left it.
func (c *call) outcome(me store.Session) string {
	switch {
	case !c.answered.IsZero():
		return "ended"
	case me.ID == c.caller.ID:
		return "cancelled"
	case c.group:
		return "missed"
	}
	return "declined"
}

// callView is a call as one device sees it.
type callView struct {
	ID       string `json:"id"`
	Contact  string `json:"contact"` // the other account, or the group
	Caller   string `json:"caller"`
	Rings    bool   `json:"rings"`          // for this person
	Answered bool   `json:"answered"`       // by anybody
	Page     string `json:"page,omitempty"` // the window of this device that holds the call
	Show     string `json:"show"`
	// The account that shows its screen.
	Presenter string `json:"presenter,omitempty"`
	// Whoever is in the call of a group, or can still answer.
	People []inCall `json:"people,omitempty"`
}

// inCall is somebody in the call of a group. For whom it still rings, there is no participant.
type inCall struct {
	ID          string `json:"id"`
	Participant string `json:"participant,omitempty"`
}

func (c *call) view(me store.Session) *callView {
	my := c.of(me)
	view := callView{ID: c.id, Contact: c.room, Caller: c.caller.ID, Rings: my.state == rings, Answered: !c.answered.IsZero(),
		Page: my.page, Show: c.show}
	if c.presenter != nil {
		view.Presenter = c.presenter.account
	}
	for _, s := range c.sides {
		switch {
		case !c.group && s != my:
			view.Contact = s.account
		case c.group && s.state != out:
			view.People = append(view.People, inCall{s.account, s.participant})
		}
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

// running is the call of a group, for whoever may still come in.
type running struct {
	ID     string   `json:"id"`
	People []string `json:"people"` // the accounts in it
}

func (cs *calls) running(room string) *running {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	c := cs.rooms[room]
	if c == nil {
		return nil
	}
	call := &running{ID: c.id}
	for _, s := range c.sides {
		if s.state == in {
			call.People = append(call.People, s.account)
		}
	}
	return call
}

// admits tells whether a window with this grant still has its place in the call.
func (cs *calls) admits(me store.Session, call, participant string) bool {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	c := cs.active[me.ID]
	if c == nil || c.id != call {
		return false
	}
	s := c.of(me)
	return s != nil && s.state == in && s.participant == participant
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

// find returns a call and the side of a device in it. It needs the lock, like take, release and settle.
func (cs *calls) find(id string, me store.Session) (*call, *side, error) {
	if c := cs.active[me.ID]; c != nil && c.id == id {
		if side := c.of(me); side != nil {
			return c, side, nil
		}
	}
	return nil, nil, errNoCall
}

// take gives the place of a person to a window.
func (cs *calls) take(c *call, s *side, me store.Session, page string, attempt int) {
	now := time.Now()
	if s.state != in {
		s.state, s.since, s.joined = in, now, false
		cs.active[s.account] = c
	}
	if !c.group {
		s.participant = me.Device
	} else if s.participant == "" || s.device.Device != me.Device || s.page != page || s.attempt != attempt {
		cs.throwOut(c, s)
		s.participant = rand.Text()
	}
	s.device, s.page, s.attempt, s.there = me, page, attempt, now
}

// throwOut ends the way of a window into the call of a group. In a pair the call is over then, or LiveKit itself puts one
// window in the place of the other.
func (cs *calls) throwOut(c *call, s *side) {
	if c.group && s.participant != "" {
		go cs.media.Remove(c.id, s.participant)
	}
	s.participant = ""
}

// release takes a person out of a call. interrupted: nobody hung up.
func (cs *calls) release(c *call, s *side, interrupted bool) {
	if s.state == out {
		return
	}
	if s.state == in && !c.answered.IsZero() {
		cs.last[s.device.Device] = &lastCall{c.id, s.page, interrupted}
	}
	if c.presenter == s {
		c.presenter = nil
	}
	cs.throwOut(c, s)
	s.state, s.page, s.attempt = out, "", 0
	delete(cs.active, s.account)
}

// settle ends a call in which nobody has anybody to talk to or to wait for. Between two people that is as soon as one of them
// is out. Whoever ends it also writes its line, so there is exactly one.
func (cs *calls) settle(c *call, interrupted bool) (over bool) {
	talking, ringing := 0, 0
	for _, s := range c.sides {
		switch s.state {
		case in:
			talking++
		case rings:
			ringing++
		}
	}
	if talking > 1 || talking == 1 && ringing > 0 {
		return false
	}
	for _, s := range c.sides {
		cs.release(c, s, interrupted)
	}
	delete(cs.rooms, c.room)
	return true
}

// startCall rings at all devices of a person, or of everybody in a group who is not in another call. If the group is in a
// call already, it lets this person in, and with the ID of that call it never begins another one. No call in the answer
// means that everybody is busy, or that the call is over.
func (p people) startCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct {
		Account, Room, Call, Page string
		Attempt                   int
	}
	if !read(w, r, &body) {
		return
	}
	if !randomID.MatchString(body.Page) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var err error
	room, group, members := body.Room, body.Room != "", []string{me.ID, body.Account}
	if group {
		members, err = p.store.Members(room, me.ID)
	} else {
		room, err = p.store.Direct(me.ID, body.Account)
	}
	if err != nil {
		answer(w, nil, err)
		return
	}
	c := &call{id: rand.Text(), room: room, group: group, caller: me, began: time.Now()}
	for _, account := range members {
		c.sides = append(c.sides, &side{account: account})
	}

	var view *callView
	var left *call
	over, busy := false, false
	p.calls.mu.Lock()
	// A window that is in a call does not begin another one. So it gave its earlier attempt up, and the word of it is still
	// on its way, or it never heard that the call began.
	if last := p.calls.active[me.ID]; last != nil && !(group && last.room == room) {
		if my := last.of(me); my != nil && my.page == body.Page && my.attempt < body.Attempt {
			left = last
			p.calls.release(left, my, true)
			over = p.calls.settle(left, true)
		}
	}
	mine, runs := p.calls.active[me.ID], p.calls.rooms[room]
	switch {
	case runs != nil && (mine == nil || mine == runs) && runs.side(me.ID).lets(me, body.Page, body.Attempt):
		// Two pressed the button at the same time, so they want to talk. Or the others of a group talk already.
		c = runs
		p.calls.take(c, c.side(me.ID), me, body.Page, body.Attempt)
		if c.answered.IsZero() {
			c.answered = time.Now()
		}
		view = c.view(me)
	case mine != nil:
		err = errElsewhere
	case body.Call != "":
		// It ended meanwhile.
	default:
		busy = true
		for _, s := range c.sides {
			if s.account != me.ID && p.calls.active[s.account] == nil {
				s.state, busy = rings, false
			}
		}
		if busy {
			break
		}
		for _, s := range c.sides {
			if s.state == rings {
				p.calls.active[s.account] = c
			}
		}
		p.calls.rooms[room] = c
		p.calls.take(c, c.side(me.ID), me, body.Page, body.Attempt)
		view = c.view(me)
		go p.watch(c)
	}
	p.calls.mu.Unlock()

	if over {
		p.record(left, left.outcome(me))
	} else if left != nil {
		p.tell(left)
	}
	if busy {
		p.record(c, "busy")
	} else if view != nil {
		p.tell(c)
	}
	answer(w, view, err)
}

// lets tells whether a window may take the place of its person: nobody has it, or the same window in an earlier attempt.
func (s *side) lets(me store.Session, page string, attempt int) bool {
	return s.state != in || s.device.Device == me.Device && s.page == page && attempt > s.attempt
}

// answerCall lets the first device win. The same window may repeat the request.
func (p people) answerCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	p.inCall(w, r, me, func(c *call, my *side, asks windows) (any, error) {
		if my.state == in && (me.ID == c.caller.ID || my.page != asks.Page) {
			return nil, errNoCall
		}
		p.calls.take(c, my, me, asks.Page, asks.Attempt)
		if c.answered.IsZero() {
			c.answered = time.Now()
		}
		return struct{}{}, nil
	})
}

// joinCall gives the call to the window that asks, and once somebody answered lets it into the LiveKit room.
func (p people) joinCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	p.inCall(w, r, me, func(c *call, my *side, asks windows) (any, error) {
		if my.state == rings {
			return nil, errNoCall
		}
		if my.page != asks.Page && c.presenter == my {
			c.presenter = nil // the other window was showing
		}
		p.calls.take(c, my, me, asks.Page, asks.Attempt)
		if c.answered.IsZero() {
			return struct{}{}, nil
		}
		my.joined = true
		grant, err := p.calls.media.Grant(c.id, my.participant, me.Name)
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
	var body struct {
		Page, From, To string
		Attempt        int
	}
	if !read(w, r, &body) {
		return
	}
	if body.To != "" && !randomID.MatchString(body.To) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	p.calls.mu.Lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	if err == nil && (c.answered.IsZero() || my.state != in || my.page != body.Page || body.Attempt < my.attempt) {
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

// endCall cancels, declines or hangs up, whatever the moment makes of it. A call that is over stays over, one that another
// window took meanwhile goes on, and so does that of a group while others are in it. If a window failed, nobody asked for the
// end, so the person stays in it as well while the window that held it before is open.
func (p people) endCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct {
		windows
		Failed bool
	}
	if !read(w, r, &body) {
		return
	}
	over := false
	p.calls.mu.Lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	if err == nil && !body.know(my) && !(body.Failed && my.page != body.Page && !p.hub.shows(my.page)) {
		err = errNoCall
	}
	if err == nil {
		p.calls.release(c, my, body.Failed)
		over = p.calls.settle(c, body.Failed)
	}
	p.calls.mu.Unlock()
	if over {
		p.record(c, c.outcome(me))
	} else if err == nil {
		p.tell(c)
	}
	answer(w, struct{}{}, nil)
}

// watch takes out of a call whoever does not answer or left without a word, until it is over.
func (p people) watch(c *call) {
	for range time.Tick(p.pace.check) {
		p.calls.mu.Lock()
		if p.calls.rooms[c.room] != c {
			p.calls.mu.Unlock()
			return
		}
		news, broke := false, false
		for _, s := range c.sides {
			if s.state == in && p.hub.shows(s.page) {
				s.there = time.Now()
			}
			switch {
			case s.state == rings && time.Since(c.began) > p.pace.ring:
			case s.state != in || c.answered.IsZero():
				continue
			// The window is gone, or perhaps nobody answers the browser's question about the microphone.
			case time.Since(s.there) > p.pace.miss, !s.joined && min(time.Since(c.answered), time.Since(s.since)) > p.pace.miss:
				broke = true
			default:
				continue
			}
			p.calls.release(c, s, true)
			news = true
		}
		over := p.calls.settle(c, broke)
		p.calls.mu.Unlock()
		switch {
		case over && c.answered.IsZero():
			p.record(c, "missed")
		case over:
			p.record(c, "ended")
		case news:
			p.tell(c)
		}
	}
}

// record writes the line of a call into the conversation, in the name of whoever began it. The call was removed before, so
// nobody else touches it.
func (p people) record(c *call, outcome string) {
	seconds := 0
	if !c.answered.IsZero() {
		seconds = int(time.Since(c.answered).Seconds())
	}
	if err := p.store.Record(c.room, c.caller, c.id, outcome, seconds); err != nil {
		log.Printf("call: %v", err)
	}
	p.tell(c)
}

// tell reaches everybody in the conversation, also whoever is not in the call.
func (p people) tell(c *call) {
	p.hub.tell(func(account string) bool { return c.side(account) != nil })
}
