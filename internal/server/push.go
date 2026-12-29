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

// wake is a word for the browsers of one person: a call rings for them, or does not ring for them any more. The call itself
// goes on changing before it is sent, so everything is written down here.
type wake struct {
	account, call string
	what          string    // ring, or what became of it: answered, declined, missed
	by            string    // the device that did it, and knows
	until         time.Time // nobody needs it afterwards
}

// takeBack is how long a push service tries to tell a browser that a call does not ring any more.
const takeBack = 2 * time.Minute

// quiet writes down that a call does not ring for a person any more. It needs the lock.
func (cs *calls) quiet(c *call, s *side, what, by string) {
	cs.wakes = append(cs.wakes, wake{s.account, c.id, what, by, time.Now().Add(takeBack)})
}

// wake tells every browser of a person that asked for it by now. A push service that is slow holds up nobody. Which word arrives
// first does not matter: a browser asks ringing() before it shows a call.
func (p people) wake(w wake) {
	browsers, err := p.store.Pushes(w.account)
	if err != nil {
		log.Printf("push: %v", err)
	}
	for _, browser := range browsers {
		if browser.Device == w.by {
			continue
		}
		message, _ := json.Marshal(map[string]string{
			"kind": w.what, "call": w.call, "device": browser.Device, "language": browser.Language})
		go func() {
			err := p.push.Send(browser, message, w.until)
			if errors.Is(err, push.ErrGone) {
				err = p.store.Forget(browser)
			}
			if err != nil {
				log.Printf("push: %v", err)
			}
		}()
	}
}

// ringing tells a browser whose page is closed who calls, as long as it rings.
func (p people) ringing(w http.ResponseWriter, r *http.Request, me store.Session) {
	var call struct {
		Caller string `json:"caller"`
		Group  bool   `json:"group"`
		Name   string `json:"name,omitempty"` // of the group, if it has one
		Left   int64  `json:"left"`
	}
	p.lock()
	c, my, err := p.calls.find(r.PathValue("call"), me)
	if err == nil && my.state != rings {
		err = errNoCall
	}
	room := ""
	if err == nil {
		call.Caller, call.Group, call.Left, room = c.caller.Name, c.group, c.left(), c.room
	}
	p.unlock()
	if call.Group {
		var contacts []store.Contact
		contacts, err = p.store.Contacts(me.ID)
		for _, contact := range contacts {
			if contact.Room == room {
				call.Name = contact.Name
			}
		}
	}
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
