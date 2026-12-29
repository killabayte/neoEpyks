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

type Sender struct {
	keys    store.PushKeys
	contact string
	client  *http.Client
	turns   chan struct{} // so many at once
}

// New returns the sender of a household. contact is the HTTPS address at which a push service finds out who sends.
func New(keys store.PushKeys, contact string, transport http.RoundTripper) *Sender {
	return &Sender{keys, contact, &http.Client{
		Transport: transport,
		Timeout:   10 * time.Second,
		// A service answers itself. Another address could be anywhere.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}, make(chan struct{}, 16)}
}

// Public is the key that a browser needs before it listens.
func (s *Sender) Public() string { return s.keys.Public }

// Send tries once. After until nobody needs the message any more, neither here nor at the push service.
func (s *Sender) Send(to store.Push, message []byte, until time.Time) error {
	if !Valid(to) {
		return errors.New("not a push service")
	}
	ctx, cancel := context.WithDeadline(context.Background(), until)
	defer cancel()
	select {
	case s.turns <- struct{}{}:
		defer func() { <-s.turns }()
	case <-ctx.Done():
		return ctx.Err()
	}
	left := int(time.Until(until).Seconds())
	if left < 1 {
		return context.DeadlineExceeded
	}
	response, err := webpush.SendNotificationWithContext(ctx, message,
		&webpush.Subscription{Endpoint: to.Endpoint, Keys: webpush.Keys{P256dh: to.P256dh, Auth: to.Auth}},
		&webpush.Options{HTTPClient: s.client, Subscriber: s.contact, TTL: left, Urgency: webpush.UrgencyHigh,
			VAPIDPublicKey: s.keys.Public, VAPIDPrivateKey: s.keys.Private})
	if err != nil {
		// The address is a secret of the browser, and this error would tell it.
		if with := (*url.Error)(nil); errors.As(err, &with) {
			err = with.Err
		}
		return err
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

// Valid tells whether a browser gave the address of a push service that we know, and keys that can be used.
func Valid(to store.Push) bool {
	address, err := url.Parse(to.Endpoint)
	if err != nil || address.Scheme != "https" || address.User != nil || address.Fragment != "" || address.Port() != "" {
		return false
	}
	public, err := base64.RawURLEncoding.DecodeString(to.P256dh)
	if err != nil {
		return false
	}
	if _, err := ecdh.P256().NewPublicKey(public); err != nil {
		return false
	}
	if secret, err := base64.RawURLEncoding.DecodeString(to.Auth); err != nil || len(secret) != 16 {
		return false
	}
	for _, service := range services {
		if address.Host == service || service[0] == '.' && strings.HasSuffix(address.Host, service) {
			return true
		}
	}
	return false
}
