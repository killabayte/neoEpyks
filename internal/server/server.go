// Package server is the HTTP side of neod.
package server

import (
	"context"
	"crypto/rand"
	"io/fs"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/store"
)

// The client loads nothing from other hosts and nobody may frame it.
const contentPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
	"connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// New serves the web client and the household, and passes call signalling on to LiveKit, whose keys it holds. wakes reaches the
// browsers whose page is closed.
func New(client fs.FS, household *store.Store, livekit *url.URL, keys media.Keys, wakes *push.Sender) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(client))
	people := people{household, rand.Text(), &hub{pages: map[chan struct{}]page{}},
		&calls{media: media.Server{Keys: keys, URL: livekit}, rooms: map[string]*call{}, active: map[string]*call{}, last: map[string]*lastCall{}}, wakes, usual, &sync.Map{}}
	mux.HandleFunc("POST /api/join", people.join)
	mux.HandleFunc("GET /api/home", people.signedIn(people.home))
	mux.HandleFunc("GET /api/ws", people.asDevice(people.live))
	mux.HandleFunc("POST /api/direct", people.asDevice(people.direct))
	mux.HandleFunc("POST /api/rooms", people.asDevice(people.group))
	mux.HandleFunc("GET /api/rooms/{room}/events", people.asDevice(people.events))
	mux.HandleFunc("POST /api/rooms/{room}/events", people.asDevice(people.send))
	mux.HandleFunc("POST /api/rooms/{room}/seen", people.asDevice(people.see))
	mux.HandleFunc("PUT /api/push", people.asDevice(people.subscribe))
	mux.HandleFunc("DELETE /api/push", people.asDevice(people.unsubscribe))
	mux.HandleFunc("POST /api/calls", people.asDevice(people.startCall))
	mux.HandleFunc("GET /api/calls/{call}/ring", people.asDevice(people.ringing))
	mux.HandleFunc("POST /api/calls/{call}/answer", people.asDevice(people.answerCall))
	mux.HandleFunc("POST /api/calls/{call}/join", people.asDevice(people.joinCall))
	mux.HandleFunc("POST /api/calls/{call}/show", people.asDevice(people.showScreen))
	mux.HandleFunc("POST /api/calls/{call}/end", people.asDevice(people.endCall))
	// Exactly the signalling paths. LiveKit's administration API stays private.
	signalling := people.signedIn(people.signalling(signallingProxy(livekit)))
	for _, path := range []string{"/rtc", "/rtc/validate", "/rtc/v1", "/rtc/v1/validate"} {
		mux.Handle("GET "+path, signalling)
	}
	// Other websites cannot act through a visitor's browser.
	return headers(http.NewCrossOriginProtection().Handler(mux))
}

// signalling lets a page through to LiveKit only while it has the place in the call for which its grant was made. LiveKit
// itself would accept a grant until it expires, and renews it during the call.
func (p people) signalling(next http.Handler) func(http.ResponseWriter, *http.Request, store.Session) {
	return func(w http.ResponseWriter, r *http.Request, me store.Session) {
		grants := r.URL.Query()["access_token"]
		if len(grants) != 1 {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var place context.Context
		if call, participant, err := p.calls.media.Read(grants[0]); err == nil {
			place = p.admits(me, call, participant)
		}
		if place == nil {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		// Whoever loses the place loses this connection as well, also while LiveKit has not answered yet.
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		defer context.AfterFunc(place, cancel)()
		next.ServeHTTP(w, r.WithContext(ctx))
	}
}

func signallingProxy(livekit *url.URL) http.Handler {
	return &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(livekit)
			// LiveKit needs only the grant. The session of the person stays here.
			r.Out.Header.Del("Cookie")
			r.Out.Header.Del("Authorization") // would count more than the grant that was looked at
		},
		// The request URL carries the grant, so it is never logged.
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, _ error) {
			if r.Context().Err() == nil {
				log.Print("LiveKit does not answer")
			}
			w.WriteHeader(http.StatusBadGateway)
		},
	}
}

func headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentPolicy)
		h.Set("Permissions-Policy", "microphone=(self), display-capture=(self), camera=(self), geolocation=()")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}
