package media

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestGrantAllowsOneShortCall(t *testing.T) {
	signed, err := Keys{"key", "secret"}.Grant("room-1", "alice", "Alice")
	if err != nil {
		t.Fatal(err)
	}
	token, err := jwt.Parse(signed, func(*jwt.Token) (any, error) { return []byte("secret"), nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer("key"), jwt.WithSubject("alice"), jwt.WithExpirationRequired())
	if err != nil {
		t.Fatal(err)
	}
	claims := token.Claims.(jwt.MapClaims)
	if expires, _ := claims.GetExpirationTime(); time.Until(expires.Time) > GrantLifetime {
		t.Errorf("expires at %v", expires)
	}
	// The exact grant: anything more is a permission nobody asked for.
	got, _ := json.Marshal(claims["video"])
	want := `{"canPublish":true,"canPublishData":false,"canPublishSources":["microphone","camera","screen_share"],"canSubscribe":true,"room":"room-1","roomJoin":true}`
	if string(got) != want {
		t.Errorf("video grant = %s\nwant %s", got, want)
	}
}
