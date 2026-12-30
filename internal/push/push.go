// Package push reaches a browser whose page is closed, through the push service of the browser's maker. The service sees that
// something came, when, and for which browser, but not what it says.
package push

import (
	"context"
	"crypto/ecdh"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/SherClockHolmes/webpush-go"

	"github.com/killabayte/neoEpyks/internal/store"
)

// ErrGone means that a browser does not listen at this address any more.
var ErrGone = errors.New("the browser does not listen there any more")

// services are the hosts of the push services, with a dot in front for all names below one. neod asks no other address that a
// browser gives it.
var services = []string{"fcm.googleapis.com", ".notify.windows.com", "updates.push.services.mozilla.com"}

// NewKeys draws the pair with which a household signs. A browser listens only to the one that it was given.
func NewKeys() (store.PushKeys, error) {
	private, public, err := webpush.GenerateVAPIDKeys()
	return store.PushKeys{Public: public, Private: private}, err
}

// most is how many messages can be on their way at once. That is a call of the largest group with several browsers each.
const most = 100

type Sender struct {
	keys    store.PushKeys
	contact string
	client  *http.Client
	turns   chan struct{}
}

// New returns the sender of a household. contact is the HTTPS address at which a push service finds out who sends.
func New(keys store.PushKeys, contact string, transport http.RoundTripper) *Sender {
	return &Sender{keys, contact, &http.Client{
		Transport: transport,
		Timeout:   10 * time.Second,
		// A service answers itself. Another address could be anywhere.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}, make(chan struct{}, most)}
}

// Public is the key that a browser needs before it listens.
func (s *Sender) Public() string { return s.keys.Public }

// Send tries once, in the background, and then calls done. After until nobody needs the message any more, neither here nor at
// the push service. An error means that it does not even try. Nothing waits here: what goes out later could reach a browser
// that somebody has revoked meanwhile.
func (s *Sender) Send(to store.Push, message []byte, until time.Time, done func(error)) error {
	if left(until) < 1 {
		return errors.New("too late")
	} else if !Valid(to) {
		return errors.New("not a push service")
	}
	select {
	case s.turns <- struct{}{}:
	default:
		return errors.New("too many messages at once")
	}
	go func() {
		err := s.send(to, message, until)
		<-s.turns
		done(err)
	}()
	return nil
}

// left is for how many whole seconds somebody still needs a message.
func left(until time.Time) int { return int(time.Until(until).Seconds()) }

// The errors do not come from elsewhere. Those can contain the address, which is a secret of the browser.
func (s *Sender) send(to store.Push, message []byte, until time.Time) error {
	ttl := left(until) // now, and not when it was asked to
	if ttl < 1 {
		return errors.New("too late")
	}
	ctx, cancel := context.WithDeadline(context.Background(), until)
	defer cancel()
	response, err := webpush.SendNotificationWithContext(ctx, message,
		&webpush.Subscription{Endpoint: to.Endpoint, Keys: webpush.Keys{P256dh: to.P256dh, Auth: to.Auth}},
		&webpush.Options{HTTPClient: s.client, Subscriber: s.contact, TTL: ttl, Urgency: webpush.UrgencyHigh,
			VAPIDPublicKey: s.keys.Public, VAPIDPrivateKey: s.keys.Private})
	if late := net.Error(nil); errors.As(err, &late) && late.Timeout() {
		return errors.New("the push service does not answer")
	} else if err != nil {
		return errors.New("the push service cannot be reached")
	}
	defer response.Body.Close()
	io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	switch {
	case response.StatusCode == http.StatusNotFound, response.StatusCode == http.StatusGone:
		return ErrGone
	case response.StatusCode >= 300:
		return fmt.Errorf("the push service answers %d", response.StatusCode)
	}
	return nil
}

// Valid tells whether a browser gave the address of a push service that we know, and keys that can be used. One address or key
// has only one spelling here.
func Valid(to store.Push) bool {
	address, err := url.Parse(to.Endpoint)
	if err != nil || address.Scheme != "https" || address.User != nil || address.Fragment != "" || address.Port() != "" ||
		address.String() != to.Endpoint || strings.ToLower(address.Host) != address.Host {
		return false
	}
	if _, err := ecdh.P256().NewPublicKey(key(to.P256dh)); err != nil || len(key(to.Auth)) != 16 {
		return false
	}
	for _, service := range services {
		if address.Host == service || service[0] == '.' && strings.HasSuffix(address.Host, service) {
			return true
		}
	}
	return false
}

// key returns nothing if a browser would write it differently. The decoder would skip line breaks, for example.
func key(text string) []byte {
	key, err := base64.RawURLEncoding.DecodeString(text)
	if err != nil || base64.RawURLEncoding.EncodeToString(key) != text {
		return nil
	}
	return key
}
