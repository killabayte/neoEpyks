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
)

func TestOnlySignallingReachesLiveKit(t *testing.T) {
	var reached []string
	livekit := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		reached = append(reached, r.Method+" "+r.URL.Path)
		if r.Header.Get("Cookie") != "" {
			t.Error("LiveKit received the session of a person")
		}
	}))
	defer livekit.Close()
	target, _ := url.Parse(livekit.URL)
	neod := httptest.NewServer(New(fstest.MapFS{"index.html": {Data: []byte("client")}}, nil, target, media.Keys{Key: "key", Secret: "secret"}))
	defer neod.Close()

	for _, request := range []struct{ method, path string }{
		{"GET", "/rtc"},
		{"GET", "/rtc/v1/validate"},
		{"POST", "/twirp/livekit.RoomService/ListRooms"},
		{"GET", "/twirp/livekit.RoomService/ListRooms"},
		{"GET", "/rtc/../twirp/livekit.RoomService/ListRooms"},
		{"GET", "/rtc/%2e%2e/twirp/livekit.RoomService/ListRooms"},
		{"POST", "/rtc"},
	} {
		r, _ := http.NewRequest(request.method, neod.URL+request.path, nil)
		r.Header.Set("Cookie", sessionCookie+"=secret")
		response, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
	}
	if got, want := strings.Join(reached, ", "), "GET /rtc, GET /rtc/v1/validate"; got != want {
		t.Errorf("LiveKit received %q, want %q", got, want)
	}
}

func TestClientIsServedUnderTheContentPolicy(t *testing.T) {
	target, _ := url.Parse("http://127.0.0.1:1")
	neod := httptest.NewServer(New(fstest.MapFS{"index.html": {Data: []byte("client")}}, nil, target, media.Keys{Key: "key", Secret: "secret"}))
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
