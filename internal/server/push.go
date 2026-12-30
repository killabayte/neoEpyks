package server

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/store"
)

// hush says why a call does not ring for a person any more.
type hush struct {
	what  string    // answered, declined or missed
	by    string    // the device that did it, and knows
	until time.Time // no browser needs it afterwards
}

// settles is for how long a push service may be wrong about a new address. In the first ten seconds Google says of some, now and
// then, that they are gone, and after that they work. again is the pause before the next attempt.
var settles, again = time.Minute, 5 * time.Second

type freshAddress struct {
	endpoint string
	since    time.Time
}

// settled tells whether one can believe that an address is gone.
func (p people) settled(to store.Push) bool {
	last, _ := p.fresh.Load(to.Device)
	fresh, _ := last.(freshAddress)
	return fresh.endpoint != to.Endpoint || time.Since(fresh.since) >= settles
}

// quiet ends the ringing for a person. It happens once in a call.
func (s *side) quiet(what, by string) {
	s.over <- hush{what, by, time.Now().Add(2 * time.Minute)}
}

// wake accompanies a call while it rings for one person. It tells every browser that asked for it, and later the same ones
// that it is over, if they still want to know. A browser that comes later has its page open. Which word arrives first does not
// matter: a browser asks ringing() before it shows a call.
func (p people) wake(account, call string, until time.Time, over <-chan hush) {
	told := map[store.Push]bool{}
	p.tell(account, call, "ring", until, func(store.Push) bool { return len(over) == 0 }, func(browser store.Push) { told[browser] = true })
	if len(told) == 0 {
		return
	}
	why := <-over
	p.tell(account, call, why.what, why.until, func(browser store.Push) bool { return browser.Device != why.by && told[browser] }, nil)
}

// tell sends one word to the browsers of a person for which it is meant. Both functions get them without the language, which can
// change at any time.
func (p people) tell(account, call, what string, until time.Time, meant func(store.Push) bool, sent func(store.Push)) {
	browsers, err := p.store.Pushes(account)
	if err != nil {
		log.Printf("push: %v", err)
	}
	for _, browser := range browsers {
		message, _ := json.Marshal(map[string]string{
			"kind": what, "call": call, "device": browser.Device, "language": browser.Language})
		browser.Language = ""
		if !meant(browser) {
			continue
		}
		err := p.push.Send(browser, message, until, func(err error) {
			if errors.Is(err, push.ErrGone) && p.settled(browser) {
				err = p.store.Forget(browser)
			} else if errors.Is(err, push.ErrGone) && what != "ring" {
				// Without this word it would go on saying there that it rings. The ringing itself is not repeated.
				time.AfterFunc(again, func() { p.tell(account, call, what, until, func(to store.Push) bool { return to == browser }, nil) })
			}
			if err != nil {
				log.Printf("push: %v", err)
			}
		})
		if err != nil {
			log.Printf("push: %v", err)
		} else if sent != nil {
			sent(browser)
		}
	}
}

// ringing tells a browser whose page is closed who calls, as long as it rings.
func (p people) ringing(w http.ResponseWriter, r *http.Request, me store.Session) {
	p.lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	var call struct {
		Caller string `json:"caller"`
		Group  bool   `json:"group"`
		Name   string `json:"name,omitempty"` // of the group, if it has one
		Left   int64  `json:"left"`
	}
	if err == nil && my.state != rings {
		err = errNoCall
	} else if err == nil {
		call.Caller, call.Group, call.Name, call.Left = c.caller.Name, c.group, c.name, c.left()
	}
	p.unlock()
	answer(w, call, err)
}

// subscribe keeps where this browser wants to hear of calls. A page repeats it at every start, and says that it has kept the
// address. If the server does not have it any more, the page needs a new one: the push service can have given it up, and the
// browser may not notice.
func (p people) subscribe(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct {
		Endpoint string
		Keys     struct{ P256dh, Auth string }
		Language string
		Kept     bool
	}
	if !read(w, r, &body) {
		return
	}
	if body.Language != "en" && body.Language != "ru" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	to := store.Push{Device: me.Device, Endpoint: body.Endpoint, P256dh: body.Keys.P256dh, Auth: body.Keys.Auth, Language: body.Language}
	if !push.Valid(to) {
		w.WriteHeader(http.StatusUnprocessableEntity)
		return
	}
	err := p.store.Subscribe(to, body.Kept)
	if errors.Is(err, store.ErrNoDevice) {
		w.WriteHeader(http.StatusGone)
		return
	}
	if err == nil && !body.Kept {
		p.fresh.Store(me.Device, freshAddress{to.Endpoint, time.Now()})
	}
	answer(w, struct{}{}, err)
}

func (p people) unsubscribe(w http.ResponseWriter, _ *http.Request, me store.Session) {
	answer(w, struct{}{}, p.store.Unsubscribe(me.Device))
}
