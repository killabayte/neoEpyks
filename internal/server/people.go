package server

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"

	"github.com/killabayte/neoEpyks/internal/store"
)

const sessionCookie = "__Host-session"

// The browser draws the secret itself, so it can repeat a request whose answer was lost.
var sessionSecret = regexp.MustCompile(`^[0-9a-f]{64}$`)

type people struct{ store *store.Store }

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
		remember(w, body.Session)
		w.WriteHeader(http.StatusNoContent)
	}
}

func (p people) home(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie(sessionCookie)
	if err != nil {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	me, err := p.store.Who(cookie.Value)
	if errors.Is(err, store.ErrNoSession) {
		w.WriteHeader(http.StatusGone) // was signed in once
		return
	} else if err != nil {
		fail(w, "home", err)
		return
	}
	others, err := p.store.Others(me.ID)
	if err != nil {
		fail(w, "home", err)
		return
	}
	remember(w, cookie.Value)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"me": me, "people": others})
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
