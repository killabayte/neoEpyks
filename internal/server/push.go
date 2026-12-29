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
	what string // answered, declined or missed
	by   string // the device that did it, and knows
}

// takeBack is how long a push service tries to tell a browser that a call does not ring any more.
const takeBack = 2 * time.Minute

// wake accompanies a call while it rings for one person. It tells every browser that asked for it, and later the same ones
// that it is over, if they still want to know. Which word arrives first does not matter: a browser asks ringing() before it
// shows a call.
func (p people) wake(account, call string, until time.Time, over <-chan hush) {
	told := map[string]string{}
	p.tell(account, call, "ring", until, func(browser store.Push) bool {
		if len(over) > 0 {
			return false
		}
		told[browser.Device] = browser.Endpoint
		return true
	})
	why := <-over
	p.tell(account, call, why.what, time.Now().Add(takeBack), func(browser store.Push) bool {
		return browser.Device != why.by && browser.Endpoint == told[browser.Device]
	})
}

// tell sends one word to the browsers of a person for which it is meant.
func (p people) tell(account, call, what string, until time.Time, meant func(store.Push) bool) {
	browsers, err := p.store.Pushes(account)
	if err != nil {
		log.Printf("push: %v", err)
	}
	for _, browser := range browsers {
		if !meant(browser) {
			continue
		}
		message, _ := json.Marshal(map[string]string{
			"kind": what, "call": call, "device": browser.Device, "language": browser.Language})
		p.push.Send(browser, message, until, func(err error) {
			if errors.Is(err, push.ErrGone) {
				err = p.store.Forget(browser)
			}
			if err != nil {
				log.Printf("push: %v", err)
			}
		})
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

// subscribe keeps where this browser wants to hear of calls. A page repeats it at every start.
func (p people) subscribe(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct {
		Endpoint string
		Keys     struct{ P256dh, Auth string }
		Language string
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
	err := p.store.Subscribe(to)
	if errors.Is(err, store.ErrNoDevice) {
		w.WriteHeader(http.StatusGone)
		return
	}
	answer(w, struct{}{}, err)
}

func (p people) unsubscribe(w http.ResponseWriter, _ *http.Request, me store.Session) {
	answer(w, struct{}{}, p.store.Unsubscribe(me.Device))
}
