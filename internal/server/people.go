package server

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/store"
)

const sessionCookie = "__Host-session"

// The browser draws the secret itself, so it can repeat a request whose answer was lost.
var sessionSecret = regexp.MustCompile(`^[0-9a-f]{64}$`)

type people struct {
	store *store.Store
	run   string // drawn at every start. The household can be one that was restored from an older backup
	hub   *hub
	calls *calls
	push  *push.Sender
	pace  pace
	fresh *sync.Map // the last new push address of a device, see settles
}

func (p people) join(w http.ResponseWriter, r *http.Request) {
	var body struct{ Invite, Session, Name string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || !sessionSecret.MatchString(body.Session) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	switch err := p.store.Join(body.Invite, body.Session, body.Name); {
	case errors.Is(err, store.ErrInvite):
		w.WriteHeader(http.StatusGone)
	case errors.Is(err, store.ErrName):
		w.WriteHeader(http.StatusUnprocessableEntity)
	case err != nil:
		fail(w, "join", err)
	default:
		p.hub.tell(func(string) bool { return true }) // a new contact for everybody
		remember(w, body.Session)
		w.WriteHeader(http.StatusNoContent)
	}
}

// signedIn lets only requests with a session through.
func (p people) signedIn(next func(http.ResponseWriter, *http.Request, store.Session)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// First everything has to be here. While somebody waits with the rest, their browser can be revoked.
		if !whole(w, r) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		cookie, err := r.Cookie(sessionCookie)
		if err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch me, err := p.store.Who(cookie.Value); {
		case errors.Is(err, store.ErrNoSession):
			w.WriteHeader(http.StatusGone) // was signed in once
		case err != nil:
			fail(w, "session", err)
		default:
			next(w, r, me)
		}
	}
}

// whole waits for the rest of a request, but not for long. A payload can grow up to six times when it is escaped.
func whole(w http.ResponseWriter, r *http.Request) bool {
	if r.Body == http.NoBody {
		return true
	}
	control := http.NewResponseController(w)
	if control.SetReadDeadline(time.Now().Add(30*time.Second)) != nil {
		return false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 6*maxPayload+1024))
	if err != nil {
		control.SetReadDeadline(time.Now()) // the server would wait for what is still missing
		return false
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	return control.SetReadDeadline(time.Time{}) == nil
}

// asDevice also makes sure that the page belongs to the session. Somebody can sign in anew in another tab while a
// message is on its way, and it must not arrive a second time or under another name.
func (p people) asDevice(next func(http.ResponseWriter, *http.Request, store.Session)) http.HandlerFunc {
	return p.signedIn(func(w http.ResponseWriter, r *http.Request, me store.Session) {
		// A browser cannot send a header when it opens a WebSocket.
		if cmp.Or(r.Header.Get("Device"), r.URL.Query().Get("device")) != me.Device {
			w.WriteHeader(http.StatusGone)
			return
		}
		next(w, r, me)
	})
}

// entry is one of the contacts, and what happens there now.
type entry struct {
	store.Contact
	Call *running `json:"call,omitempty"` // of a group
}

func (p people) home(w http.ResponseWriter, r *http.Request, me store.Session) {
	contacts, err := p.store.Contacts(me.ID)
	if cookie, _ := r.Cookie(sessionCookie); err == nil {
		remember(w, cookie.Value)
	}
	entries := make([]entry, len(contacts))
	p.lock()
	call, last := p.calls.current(me)
	for i, contact := range contacts {
		entries[i].Contact = contact
		if contact.Members != nil {
			entries[i].Call = p.calls.running(contact.Room)
		}
	}
	p.unlock()
	answer(w, map[string]any{"run": p.run, "me": me.Person, "device": me.Device, "people": entries, "call": call, "lastCall": last,
		"pushKey": p.push.Public()}, err)
}

// remember keeps the browser signed in for as long as browsers allow, counted from the last visit.
func remember(w http.ResponseWriter, session string) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: session, Path: "/", MaxAge: 400 * 24 * 60 * 60,
		Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode,
	})
}

func fail(w http.ResponseWriter, what string, err error) {
	log.Printf("%s: %v", what, err)
	w.WriteHeader(http.StatusInternalServerError)
}
