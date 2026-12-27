package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/killabayte/neoEpyks/internal/store"
)

func TestJoinAndHome(t *testing.T) {
	household, err := store.Create(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer household.Close()
	target, _ := url.Parse("http://127.0.0.1:1")
	neod := httptest.NewServer(New(fstest.MapFS{}, household, target))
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
