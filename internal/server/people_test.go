package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/store"
)

func TestJoinAndHome(t *testing.T) {
	household, err := store.Create(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer household.Close()
	target, _ := url.Parse("http://127.0.0.1:1")
	neod := httptest.NewServer(New(fstest.MapFS{}, household, target, media.Keys{Key: "key", Secret: "secret"}, &push.Sender{}))
	defer neod.Close()
	invitation, _ := household.Invite("example.org", "")

	call := func(method, path, body string, header http.Header) (*http.Response, string) {
		r, _ := http.NewRequest(method, neod.URL+path, strings.NewReader(body))
		r.Header = header
		response, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		text, _ := io.ReadAll(response.Body)
		return response, string(text)
	}
	secret := strings.Repeat("0a", 32)
	join := func(session, name string, header http.Header) *http.Response {
		response, _ := call("POST", "/api/join", `{"invite":"`+invitation+`","session":"`+session+`","name":"`+name+`"}`, header)
		return response
	}

	if got := join(secret, "Eve", http.Header{"Sec-Fetch-Site": {"cross-site"}}).StatusCode; got != http.StatusForbidden {
		t.Errorf("from another website: %d", got)
	}
	if got := join("short", "Anna", nil).StatusCode; got != http.StatusBadRequest {
		t.Errorf("weak secret: %d", got)
	}
	if got := join(secret, strings.Repeat("a", 5000), nil).StatusCode; got != http.StatusBadRequest {
		t.Errorf("large request: %d", got)
	}
	if got := join(secret, " ", nil).StatusCode; got != http.StatusUnprocessableEntity {
		t.Errorf("no name: %d", got)
	}
	joined := join(secret, "Anna", nil)
	if joined.StatusCode != http.StatusNoContent {
		t.Fatalf("join: %d", joined.StatusCode)
	}
	if got := join(strings.Repeat("0b", 32), "Eve", nil).StatusCode; got != http.StatusGone {
		t.Errorf("used invitation: %d", got)
	}

	cookie := joined.Header.Get("Set-Cookie")
	for _, part := range []string{"__Host-session=" + secret, "Path=/", "Max-Age=34560000", "HttpOnly", "Secure", "SameSite=Strict"} {
		if !strings.Contains(cookie, part) {
			t.Errorf("Set-Cookie %q lacks %q", cookie, part)
		}
	}
	if response, _ := call("GET", "/api/home", "", nil); response.StatusCode != http.StatusUnauthorized {
		t.Errorf("home without a session: %d", response.StatusCode)
	}
	if response, _ := call("GET", "/api/home", "", http.Header{"Cookie": {"__Host-session=revoked"}}); response.StatusCode != http.StatusGone {
		t.Errorf("home with an ended session: %d", response.StatusCode)
	}
	response, body := call("GET", "/api/home", "", http.Header{"Cookie": {"__Host-session=" + secret}})
	if response.StatusCode != http.StatusOK || !strings.Contains(body, `"name":"Anna"`) || !strings.Contains(body, `"people":[]`) {
		t.Errorf("home: %d %s", response.StatusCode, body)
	}
	if response.Header.Get("Set-Cookie") != cookie {
		t.Error("a visit does not renew the session")
	}
	if got := response.Header.Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q", got)
	}
}

func TestConversation(t *testing.T) {
	household, err := store.Create(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer household.Close()
	target, _ := url.Parse("http://127.0.0.1:1")
	neod := httptest.NewServer(New(fstest.MapFS{}, household, target, media.Keys{Key: "key", Secret: "secret"}, &push.Sender{}))
	defer neod.Close()
	for _, name := range []string{"anna", "peter", "eve"} {
		invitation, _ := household.Invite("example.org", "")
		if err := household.Join(invitation, name, name); err != nil {
			t.Fatal(err)
		}
	}
	var device func(who string) string
	call := func(who, method, path, body string) (int, string) {
		t.Helper()
		r, _ := http.NewRequest(method, neod.URL+path, strings.NewReader(body))
		if who != "" {
			r.Header.Set("Cookie", sessionCookie+"="+who)
			r.Header.Set("Device", device(who))
		}
		response, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		text, _ := io.ReadAll(response.Body)
		return response.StatusCode, strings.TrimSpace(string(text))
	}
	peter, _ := household.Who("peter")
	device = func(who string) string { session, _ := household.Who(who); return session.Device }
	_, body := call("anna", "POST", "/api/direct", `{"account":"`+peter.ID+`"}`)
	var direct struct{ Room string }
	if err := json.Unmarshal([]byte(body), &direct); err != nil || direct.Room == "" {
		t.Fatalf("direct: %s", body)
	}
	events := "/api/rooms/" + direct.Room + "/events"
	seen := "/api/rooms/" + direct.Room + "/seen"
	id := strings.Repeat("0a", 16)
	message := func(id, version, payload string) string {
		text, _ := json.Marshal(payload)
		return `{"id":"` + id + `","version":` + version + `,"payload":` + string(text) + `}`
	}

	for _, test := range []struct {
		what, who, method, path, body string
		want                          int
	}{
		{"nobody writes", "", "POST", events, message(id, "1", "x"), 401},
		{"nobody reads", "", "GET", events, "", 401},
		{"an ended session", "gone", "GET", events, "", 410},
		{"weak ID", "anna", "POST", events, message("1", "1", "x"), 400},
		{"no version", "anna", "POST", events, message(id, "0", "x"), 400},
		{"too long", "anna", "POST", events, message(id, "1", strings.Repeat("x", maxPayload+1)), 413},
		{"longest, all escaped", "anna", "POST", events, message(id, "1", strings.Repeat("\x01", maxPayload)), 200},
		{"repeated", "anna", "POST", events, message(id, "1", strings.Repeat("\x01", maxPayload)), 200},
		{"other content", "anna", "POST", events, message(id, "1", "x"), 409},
		{"a stranger writes", "eve", "POST", events, message(id, "1", "x"), 404},
		{"a stranger reads", "eve", "GET", events, "", 404},
		{"a stranger marks", "eve", "POST", seen, `{"seq":1}`, 404},
		{"no such place", "peter", "GET", events + "?after=x", "", 400},
		{"read", "peter", "GET", events + "?after=0", "", 200},
		{"mark", "peter", "POST", seen, `{"seq":1}`, 200},
		{"mark the future", "peter", "POST", seen, `{"seq":2}`, 404},
	} {
		if got, body := call(test.who, test.method, test.path, test.body); got != test.want {
			t.Errorf("%s: %d %.80s, want %d", test.what, got, body, test.want)
		}
	}
	// The page was opened for another session than the browser has now.
	device = func(string) string { return peter.Device }
	if got, body := call("anna", "POST", events, message(strings.Repeat("0b", 16), "1", "x")); got != 410 {
		t.Errorf("a page of another session writes: %d %s", got, body)
	}
	if _, body := call("peter", "GET", events, ""); strings.Count(body, `"seq"`) != 1 {
		t.Errorf("Peter reads %.200s", body)
	}
}
