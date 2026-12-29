package server

import (
	"context"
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
// of a call is a line in the conversation. Everybody uses lock() and unlock().
type calls struct {
	media  media.Server
	left   leavers
	mu     sync.Mutex
	news   []news               // what changed under the lock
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

// news is a call that changed. outcome is what became of it, and nothing if it goes on.
type news struct {
	call    *call
	outcome string
}

type call struct {
	id, room string
	group    bool
	name     string        // of the group, if it has one
	caller   store.Session // began it, and can leave it like everybody else
	sides    []*side       // everybody in the conversation
	until    time.Time     // it rings for nobody afterwards
	answered time.Time     // zero until the first one answers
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
	over    chan hush // the one word that it does not ring any more
	device  store.Session
	page    string
	attempt int       // which of its attempts to be in a call this is
	there   time.Time // when the window was last connected
	// A new one whenever a window gets the place, also the same window again. So a late request can tell which one it means.
	place  string
	since  time.Time // when the window got it
	joined bool      // the window was let into the LiveKit room
	// In a group it ends with the place.
	open  context.Context
	close context.CancelFunc
	// The last attempt of each window that got the place or gave it up. A request to come in can arrive after both.
	tried map[string]int
}

func (s *side) tries(page string, attempt int) {
	if s.tried == nil {
		s.tried = map[string]int{}
	}
	s.tried[page] = max(s.tried[page], attempt)
}

// spent tells that a window had a place in this attempt already, or gave it up. It gets no new one for it.
func (s *side) spent(page string, attempt int) bool {
	last, ok := s.tried[page]
	return ok && attempt <= last
}

// participant is the name of a window in the LiveKit room. In a group nobody has the same one twice: whoever left may not
// come back with an old grant, and to throw out the one who left must not hit the one who came again.
func (c *call) participant(s *side) string {
	if c.group {
		return s.place
	}
	return s.device.Device
}

func (c *call) side(account string) *side {
	for _, s := range c.sides {
		if s.account == account {
			return s
		}
	}
	return nil
}

// left is how long it can still ring, in milliseconds.
func (c *call) left() int64 { return max(0, time.Until(c.until).Milliseconds()) }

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
	Left     int64  `json:"left,omitempty"` // while it does: for how long, in milliseconds
	Answered bool   `json:"answered"`       // by anybody
	Page     string `json:"page,omitempty"` // the window of this device that holds the call
	Place    string `json:"place,omitempty"`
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
		Page: my.page, Place: my.place, Show: c.show}
	if view.Rings {
		view.Left = c.left()
	}
	if c.presenter != nil {
		view.Presenter = c.presenter.account
	}
	for _, s := range c.sides {
		switch {
		case !c.group && s != my:
			view.Contact = s.account
		case c.group && s.state != out:
			view.People = append(view.People, inCall{s.account, s.place})
		}
	}
	return &view
}

// current returns the call of a device and the one before it, nil if there is none. It needs the lock.
func (cs *calls) current(me store.Session) (*callView, *lastCall) {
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

// running returns the call of a conversation, nil if there is none. It needs the lock.
func (cs *calls) running(room string) *running {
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

// admits returns what ends when a window with this grant loses its place in the call, and nothing if it has none.
func (p people) admits(me store.Session, call, participant string) context.Context {
	p.lock()
	defer p.unlock()
	c := p.calls.active[me.ID]
	if c == nil || c.id != call {
		return nil
	}
	s := c.of(me)
	if s == nil || s.state != in || c.participant(s) != participant {
		return nil
	}
	return s.open
}

// windows are the one that asks and the place that its person saw, of another window. That is none while it rings for them.
// A window counts its attempts to be in a call. A request that comes late does nothing if another window took the call
// meanwhile, or the same one in a later attempt.
type windows struct {
	Page, From string
	Attempt    int
}

func (w windows) know(s *side) bool {
	if s.page == w.Page {
		return w.Attempt >= s.attempt
	}
	return s.place == w.From
}

// lock begins a step. Time counts before anybody's request: whoever ran out of it is out, even if watch() did not come by yet.
func (p people) lock() {
	p.calls.mu.Lock()
	for _, c := range p.calls.rooms {
		p.expire(c)
	}
}

// unlock ends a step. It writes the line of each call that ended in it, and tells everybody in the conversation.
func (p people) unlock() {
	all := p.calls.news
	p.calls.news = nil
	p.calls.mu.Unlock()
	for _, n := range all {
		if n.outcome != "" {
			p.record(n.call, n.outcome)
		}
		// Everybody in the conversation, also whoever is not in the call.
		p.hub.tell(func(account string) bool { return n.call.side(account) != nil })
	}
}

// tick is a step in which nobody does anything. The time that a window was away counts before it is back.
func (p people) tick() {
	p.lock()
	p.unlock()
}

// changed needs the lock, like everything from here to startCall.
func (cs *calls) changed(c *call, outcome string) {
	for i, n := range cs.news {
		if n.call == c {
			cs.news[i].outcome = outcome // it was not over before
			return
		}
	}
	cs.news = append(cs.news, news{c, outcome})
}

// expire takes out of a call whoever does not answer or left without a word.
func (p people) expire(c *call) {
	outcome, broke := "missed", false
	if !c.answered.IsZero() {
		outcome = "ended"
	}
	for _, s := range c.sides {
		if s.state == in && p.hub.shows(s.page) {
			s.there = time.Now()
		}
		switch {
		case s.state == rings && time.Now().After(c.until):
		case s.state != in || c.answered.IsZero():
			continue
		// The window is gone, or perhaps nobody answers the browser's question about the microphone.
		case time.Since(s.there) > p.pace.miss, !s.joined && min(time.Since(c.answered), time.Since(s.since)) > p.pace.miss:
			broke = true
		default:
			continue
		}
		p.calls.release(c, s, true, "")
	}
	p.calls.settle(c, outcome, broke)
}

// find returns a call and the side of a device in it.
func (cs *calls) find(id string, me store.Session) (*call, *side, error) {
	if c := cs.active[me.ID]; c != nil && c.id == id {
		if side := c.of(me); side != nil {
			return c, side, nil
		}
	}
	return nil, nil, errNoCall
}

// take gives the place of a person to a window. Whoever comes to somebody who is in the call already begins the talk.
func (cs *calls) take(c *call, s *side, me store.Session, page string, attempt int) {
	now := time.Now()
	if s.state != in {
		if s.state == rings {
			s.over <- hush{"answered", me.Device}
		}
		if c.answered.IsZero() && c.count(in) > 0 {
			c.answered = now
		}
		s.state = in
		cs.active[s.account] = c
	}
	if s.device.Device != me.Device || s.page != page || s.attempt != attempt || s.place == "" {
		cs.throwOut(c, s)
		s.place, s.since, s.joined, s.open = rand.Text(), now, false, context.Background()
		if c.group {
			s.open, s.close = context.WithCancel(s.open)
		}
		s.tries(page, attempt)
	}
	s.device, s.page, s.attempt, s.there = me, page, attempt, now
	cs.changed(c, "")
}

// throwOut takes the place from a window. In a pair the call is over then, or LiveKit itself puts one window in the place of
// the other.
func (cs *calls) throwOut(c *call, s *side) {
	switch {
	case s.close == nil:
	case s.joined:
		go cs.remove(leaver{c.id, s.place}, s.close)
	default:
		s.close() // it never had a grant
	}
	s.place, s.open, s.close = "", nil, nil
}

// leaver is a window that has to leave a LiveKit room.
type leaver struct{ room, participant string }

// leavers are those that LiveKit did not confirm to be gone. The end of the call does not help: two pages that have lost this
// server can still hear each other.
type leavers struct {
	mu  sync.Mutex
	all []leaver
}

// remove gets a window out of a LiveKit room. LiveKit tells the window why, if it answers at once. Then every connection of
// the window ends, also one that LiveKit did not let in yet, and without one nobody gets into the room. What LiveKit made of
// the last one goes as well.
func (cs *calls) remove(who leaver, disconnect func()) {
	time.AfterFunc(time.Second, disconnect)
	cs.media.Remove(who.room, who.participant)
	disconnect()
	time.Sleep(time.Second)
	err := cs.media.Remove(who.room, who.participant)
	if err == nil {
		return
	}
	log.Printf("LiveKit does not remove a participant, trying again: %v", err)
	cs.left.mu.Lock()
	defer cs.left.mu.Unlock()
	if cs.left.all = append(cs.left.all, who); len(cs.left.all) == 1 {
		go cs.insist()
	}
}

// insist asks LiveKit until everybody has left who has to. There is one request at a time, however many wait.
func (cs *calls) insist() {
	pause := time.Second
	for waiting := true; waiting; {
		time.Sleep(pause)
		cs.left.mu.Lock()
		who := cs.left.all[0]
		cs.left.mu.Unlock()
		err := cs.media.Remove(who.room, who.participant)
		cs.left.mu.Lock()
		cs.left.all = cs.left.all[1:]
		if err == nil {
			pause = 0
		} else {
			cs.left.all = append(cs.left.all, who) // after the others
			pause = max(time.Second, min(2*pause, time.Minute))
		}
		waiting = len(cs.left.all) > 0
		cs.left.mu.Unlock()
	}
}

// release takes a person out of a call. interrupted: nobody hung up. by: the device on which this happened.
func (cs *calls) release(c *call, s *side, interrupted bool, by string) {
	switch {
	case s.state == out:
		return
	case s.state == rings && by != "" && !interrupted:
		s.over <- hush{"declined", by}
	case s.state == rings:
		s.over <- hush{"missed", by}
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
	cs.changed(c, "")
}

func (c *call) count(what state) (n int) {
	for _, s := range c.sides {
		if s.state == what {
			n++
		}
	}
	return n
}

// settle ends a call in which nobody has anybody to talk to or to wait for. Between two people that is as soon as one of them
// is out. outcome is what becomes of it then.
func (cs *calls) settle(c *call, outcome string, interrupted bool) {
	if talking := c.count(in); talking > 1 || talking == 1 && c.count(rings) > 0 {
		return
	}
	for _, s := range c.sides {
		cs.release(c, s, interrupted, "")
	}
	delete(cs.rooms, c.room)
	cs.changed(c, outcome)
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
	room, group, name, members := body.Room, body.Room != "", "", []string{me.ID, body.Account}
	if group {
		name, members, err = p.store.Members(room, me.ID)
	} else {
		room, err = p.store.Direct(me.ID, body.Account)
	}
	if err != nil {
		answer(w, nil, err)
		return
	}
	c := &call{id: rand.Text(), room: room, group: group, caller: me, name: name}
	for _, account := range members {
		c.sides = append(c.sides, &side{account: account})
	}

	p.lock()
	view, err := p.start(c, me, windows{Page: body.Page, Attempt: body.Attempt}, body.Call)
	p.unlock()
	answer(w, view, err)
}

// start decides what becomes of a new call. A person who wants to come into the call that runs names it.
func (p people) start(c *call, me store.Session, asks windows, wanted string) (*callView, error) {
	runs := p.calls.rooms[c.room]
	if wanted != "" && (runs == nil || runs.id != wanted) {
		return nil, nil // it ended meanwhile
	}
	// A window that is in a call does not begin another one. So it gave its earlier attempt up, and the word of it is still
	// on its way, or it never heard that the call began.
	if last := p.calls.active[me.ID]; last != nil && !(c.group && last == runs) {
		if my := last.of(me); my != nil && my.page == asks.Page && my.attempt < asks.Attempt {
			outcome := last.outcome(me)
			p.calls.release(last, my, true, "")
			p.calls.settle(last, outcome, true)
			runs = p.calls.rooms[c.room]
		}
	}
	mine := p.calls.active[me.ID]
	if runs != nil && (mine == nil || mine == runs) && runs.side(me.ID).lets(me, asks.Page, asks.Attempt) {
		// Two pressed the button at the same time, so they want to talk. Or the others of a group talk already.
		p.calls.take(runs, runs.side(me.ID), me, asks.Page, asks.Attempt)
		return runs.view(me), nil
	}
	if mine != nil {
		return nil, errElsewhere
	}
	if runs != nil || wanted != "" {
		return nil, nil // it left that call again after this request, or ended it with this one
	}
	c.until = time.Now().Add(p.pace.ring)
	for _, s := range c.sides {
		if s.account != me.ID && p.calls.active[s.account] == nil {
			s.state = rings
			p.calls.active[s.account] = c
			s.over = make(chan hush, 1)
			go p.wake(s.account, c.id, c.until, s.over)
		}
	}
	if c.count(rings) == 0 {
		p.calls.changed(c, "busy")
		return nil, nil
	}
	p.calls.rooms[c.room] = c
	p.calls.take(c, c.side(me.ID), me, asks.Page, asks.Attempt)
	go p.watch(c)
	return c.view(me), nil
}

// lets tells whether a window may take the place of its person: nobody has it, or the same window in an earlier attempt.
func (s *side) lets(me store.Session, page string, attempt int) bool {
	return !s.spent(page, attempt) && (s.state != in || s.device.Device == me.Device && s.page == page)
}

// answerCall lets the first device win. The same window may repeat the request.
func (p people) answerCall(w http.ResponseWriter, r *http.Request, me store.Session) {
	p.inCall(w, r, me, func(c *call, my *side, asks windows) (any, error) {
		if my.state == in && (me.ID == c.caller.ID || my.page != asks.Page) {
			return nil, errNoCall
		}
		p.calls.take(c, my, me, asks.Page, asks.Attempt)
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
		grant, err := p.calls.media.Grant(c.id, c.participant(my), me.Name)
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
	p.lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	has := err == nil && my.page == body.Page && my.attempt == body.Attempt // and asks once more
	if err == nil && (!body.know(my) || !has && my.spent(body.Page, body.Attempt)) {
		err = errNoCall
	}
	var result any
	if err == nil {
		result, err = act(c, my, body)
	}
	p.unlock()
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
	p.lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	if err == nil && (c.answered.IsZero() || my.state != in || my.page != body.Page || body.Attempt != my.attempt) {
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
	if err == nil {
		p.calls.changed(c, "")
	}
	p.unlock()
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
	if !randomID.MatchString(body.Page) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	id := r.PathValue("call")
	p.lock()
	// The request to come in with this attempt can still be on its way.
	for _, c := range p.calls.rooms {
		if my := c.side(me.ID); c.id == id && my != nil {
			my.tries(body.Page, body.Attempt)
		}
	}
	c, my, err := p.calls.find(id, me)
	if err == nil && body.know(my) && !(body.Failed && my.page != body.Page && p.hub.shows(my.page)) {
		outcome := c.outcome(me)
		p.calls.release(c, my, body.Failed, me.Device)
		p.calls.settle(c, outcome, body.Failed)
	}
	p.unlock()
	answer(w, struct{}{}, nil)
}

// watch lets the time count while nobody does anything, until the call is over.
func (p people) watch(c *call) {
	for range time.Tick(p.pace.check) {
		p.lock()
		runs := p.calls.rooms[c.room] == c
		p.unlock()
		if !runs {
			return
		}
	}
}

// record writes the line of a call into the conversation, in the name of whoever began it. The call is over, so nobody else
// touches it.
func (p people) record(c *call, outcome string) {
	seconds := 0
	if !c.answered.IsZero() {
		seconds = int(time.Since(c.answered).Seconds())
	}
	if err := p.store.Record(c.room, c.caller, c.id, outcome, seconds); err != nil {
		log.Printf("call: %v", err)
	}
}
