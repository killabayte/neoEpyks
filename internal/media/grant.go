// Package media issues access to calls on the LiveKit server.
package media

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// GrantLifetime limits when a grant can be used to join. LiveKit renews the
// access of a participant who is already in the call.
const GrantLifetime = time.Minute

// Keys are what neod and the LiveKit server share.
type Keys struct{ Key, Secret string }

type claims struct {
	jwt.RegisteredClaims
	Name  string     `json:"name"`
	Video videoGrant `json:"video"`
}

// Server is where the calls are.
type Server struct {
	Keys
	URL *url.URL
}

// videoGrant is the part of LiveKit's grant that neoEpyks uses.
type videoGrant struct {
	RoomJoin          bool     `json:"roomJoin"`
	Room              string   `json:"room"`
	CanSubscribe      bool     `json:"canSubscribe"`
	CanPublish        bool     `json:"canPublish"`
	CanPublishSources []string `json:"canPublishSources"`
	CanPublishData    bool     `json:"canPublishData"`
}

// Grant lets one participant join one call, speak, show a face and a screen in it, and point at the screen of another, nothing
// else. LiveKit knows no smaller right for the points than any data, so the pages check what they get.
func (k Keys) Grant(room, participant, name string) (string, error) {
	now := time.Now()
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    k.Key,
			Subject:   participant,
			NotBefore: jwt.NewNumericDate(now.Add(-10 * time.Second)),
			ExpiresAt: jwt.NewNumericDate(now.Add(GrantLifetime)),
		},
		Name: name,
		Video: videoGrant{
			RoomJoin:          true,
			Room:              room,
			CanSubscribe:      true,
			CanPublish:        true,
			CanPublishSources: []string{"microphone", "camera", "screen_share"},
			CanPublishData:    true,
		},
	}).SignedString([]byte(k.Secret))
}

// Read returns for which call and which participant a grant was made. LiveKit signs the ones that it renews with the same
// keys.
func (k Keys) Read(grant string) (room, participant string, err error) {
	var c claims
	_, err = jwt.ParseWithClaims(grant, &c, func(*jwt.Token) (any, error) { return []byte(k.Secret), nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(k.Key), jwt.WithExpirationRequired())
	return c.Video.Room, c.Subject, err
}

// Remove throws a participant out of a call that goes on. It is no error if there is none.
func (s Server) Remove(room, participant string) error {
	now := time.Now()
	access, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"iss": s.Key, "nbf": now.Add(-10 * time.Second).Unix(), "exp": now.Add(GrantLifetime).Unix(),
		"video": map[string]any{"roomAdmin": true, "room": room},
	}).SignedString([]byte(s.Secret))
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]string{"room": room, "identity": participant})
	r, err := http.NewRequest("POST", s.URL.JoinPath("twirp/livekit.RoomService/RemoveParticipant").String(), bytes.NewReader(body))
	if err != nil {
		return err
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+access)
	response, err := (&http.Client{Timeout: 10 * time.Second}).Do(r)
	if err != nil {
		return err
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK && response.StatusCode != http.StatusNotFound {
		return fmt.Errorf("status %d", response.StatusCode)
	}
	return nil
}
