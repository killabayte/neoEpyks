// Package media issues access to calls on the LiveKit server.
package media

import (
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

// videoGrant is the part of LiveKit's grant that neoEpyks uses.
type videoGrant struct {
	RoomJoin          bool     `json:"roomJoin"`
	Room              string   `json:"room"`
	CanSubscribe      bool     `json:"canSubscribe"`
	CanPublish        bool     `json:"canPublish"`
	CanPublishSources []string `json:"canPublishSources"`
	CanPublishData    bool     `json:"canPublishData"`
}

// Grant lets one participant join one call, speak and show a screen in it, nothing else.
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
			CanPublishSources: []string{"microphone", "screen_share"},
		},
	}).SignedString([]byte(k.Secret))
}
