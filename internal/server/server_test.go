package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/push"
)

// Only the window that has the place in a call reaches LiveKit, only its signalling, and only with the grant for this place.
func TestOnlySignallingReachesLiveKit(t *testing.T) {
	var reached []string
	livekit := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		reached = append(reached, r.Method+" "+r.URL.Path)
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("LiveKit received more than the grant")
		}
	}))
	defer livekit.Close()
	h := newHouseholdAt(t, livekit.URL, "a1", "b2", "e3")
	call, _ := h.call("a1", "b2")
	h.act("b2", call.ID, "answer")
	grant, other := h.grant("a1", call.ID), h.grant("b2", call.ID)
	forged, _ := media.Keys{Key: "key", Secret: "another"}.Grant(call.ID, h.who["a1"].Device, "a1")
	elsewhere, _ := media.Keys{Key: "key", Secret: "secret"}.Grant("another", h.who["a1"].Device, "a1")

	ask := func(name, method, path string, grants ...string) {
		t.Helper()
		for i, grant := range grants {
			path += []string{"?", "&"}[min(i, 1)] + "access_token=" + grant
		}
		r, _ := http.NewRequest(method, h.url+path, nil)
		r.Header.Set("Cookie", sessionCookie+"="+strings.Repeat(name, 32))
		r.Header.Set("Authorization", "Bearer "+other)
		response, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
	}
	reaches := func(want string) {
		t.Helper()
		if got := strings.Join(reached, ", "); got != want {
			t.Errorf("LiveKit received %q, want %q", got, want)
		}
		reached = nil
	}
	for _, path := range []string{"/rtc", "/rtc/validate", "/rtc/v1", "/rtc/v1/validate"} {
		ask("a1", "GET", path, grant)
		reaches("GET " + path)
		for _, name := range []string{"b2", "e3", "ff"} { // the other one, somebody else, nobody
			ask(name, "GET", path, grant)
		}
		for _, bad := range [][]string{nil, {""}, {forged}, {elsewhere}, {other}, {grant, grant}} {
			ask("a1", "GET", path, bad...)
		}
		ask("a1", "POST", path, grant)
		reaches("")
	}
	for _, path := range []string{"/twirp/livekit.RoomService/ListRooms", "/rtc/../twirp/livekit.RoomService/ListRooms",
		"/rtc/%2e%2e/twirp/livekit.RoomService/ListRooms"} {
		ask("a1", "GET", path, grant)
		ask("a1", "POST", path, grant)
	}
	reaches("")
	h.act("b2", call.ID, "end")
	ask("a1", "GET", "/rtc/v1", grant)
	reaches("")
}

func TestClientIsServedUnderTheContentPolicy(t *testing.T) {
	target, _ := url.Parse("http://127.0.0.1:1")
	neod := httptest.NewServer(New(fstest.MapFS{"index.html": {Data: []byte("client")}}, nil, target, media.Keys{Key: "key", Secret: "secret"}, &push.Sender{}))
	defer neod.Close()

	response, err := http.Get(neod.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if body, _ := io.ReadAll(response.Body); string(body) != "client" {
		t.Errorf("body = %q", body)
	}
	if got := response.Header.Get("Content-Security-Policy"); got != contentPolicy {
		t.Errorf("Content-Security-Policy = %q", got)
	}
}
