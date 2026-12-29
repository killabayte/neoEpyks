package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strconv"

	"github.com/killabayte/neoEpyks/internal/store"
)

const maxPayload = 16 << 10

// What the browsers draw themselves: the IDs of messages, of groups and of open pages.
var randomID = regexp.MustCompile(`^[0-9a-f]{32}$`)

// direct finds or starts the conversation with one person.
func (p people) direct(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct{ Account string }
	if !read(w, r, &body) {
		return
	}
	room, err := p.store.Direct(me.ID, body.Account)
	answer(w, map[string]string{"room": room}, err)
}

// group starts a conversation of several people.
func (p people) group(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct {
		ID, Name string
		People   []string // the others
	}
	if !read(w, r, &body) {
		return
	}
	if !randomID.MatchString(body.ID) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	members, err := p.store.Group(body.ID, me.ID, body.Name, body.People)
	if err == nil {
		p.hub.tell(func(account string) bool { return slices.Contains(members, account) })
	}
	answer(w, struct{}{}, err)
}

func (p people) send(w http.ResponseWriter, r *http.Request, me store.Session) {
	var m store.Message
	if !read(w, r, &m) {
		return
	}
	if !randomID.MatchString(m.ID) || m.Version < 1 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if len(m.Payload) > maxPayload {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}
	event, concerns, err := p.store.Send(r.PathValue("room"), me, m)
	p.hub.tell(func(account string) bool { return slices.Contains(concerns, account) })
	answer(w, event, err)
}

func (p people) events(w http.ResponseWriter, r *http.Request, me store.Session) {
	after := int64(-1)
	if text := r.FormValue("after"); text != "" {
		var err error
		if after, err = strconv.ParseInt(text, 10, 64); err != nil || after < 0 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	}
	events, err := p.store.Events(r.PathValue("room"), me.ID, after)
	answer(w, events, err)
}

func (p people) see(w http.ResponseWriter, r *http.Request, me store.Session) {
	var body struct{ Seq int64 }
	if !read(w, r, &body) {
		return
	}
	further, err := p.store.See(r.PathValue("room"), me.ID, body.Seq)
	if further {
		p.hub.tell(func(account string) bool { return account == me.ID })
	}
	answer(w, struct{}{}, err)
}

// read takes the JSON of a request. A payload can grow up to six times when it is escaped.
func read(w http.ResponseWriter, r *http.Request, body any) bool {
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 6*maxPayload+1024)).Decode(body) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return false
	}
	return true
}

func answer(w http.ResponseWriter, body any, err error) {
	switch {
	case errors.Is(err, store.ErrNoRoom), errors.Is(err, store.ErrNoAccount), errors.Is(err, errNoCall):
		w.WriteHeader(http.StatusNotFound)
	case errors.Is(err, store.ErrConflict), errors.Is(err, errElsewhere), errors.Is(err, errOtherTurn):
		w.WriteHeader(http.StatusConflict)
	case errors.Is(err, store.ErrName), errors.Is(err, store.ErrMembers):
		w.WriteHeader(http.StatusUnprocessableEntity)
	case err != nil:
		fail(w, "conversation", err)
	default:
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(body)
	}
}
