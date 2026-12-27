// Package server is the HTTP side of neod.
package server

import (
	"io/fs"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
)

// The client loads nothing from other hosts and nobody may frame it.
const contentPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
	"connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// New serves the web client and passes call signalling on to LiveKit.
func New(client fs.FS, livekit *url.URL) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(client))
	// Exactly the signalling paths. LiveKit's administration API stays private.
	signalling := signallingProxy(livekit)
	for _, path := range []string{"/rtc", "/rtc/validate", "/rtc/v1", "/rtc/v1/validate"} {
		mux.Handle("GET "+path, signalling)
	}
	return headers(mux)
}

func signallingProxy(livekit *url.URL) http.Handler {
	return &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) { r.SetURL(livekit) },
		// The request URL carries the grant, so it is never logged.
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			log.Print("LiveKit does not answer")
			w.WriteHeader(http.StatusBadGateway)
		},
	}
}

func headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentPolicy)
		h.Set("Permissions-Policy", "microphone=(self), display-capture=(self), camera=(), geolocation=()")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}
