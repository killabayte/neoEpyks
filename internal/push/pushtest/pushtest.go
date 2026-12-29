// Package pushtest plays the browsers and the push service for tests.
package pushtest

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/killabayte/neoEpyks/internal/store"
)

// Browser is the receiving end of RFC 8291.
type Browser struct {
	Private *ecdh.PrivateKey
	Auth    []byte
}

func (b Browser) Open(message []byte) ([]byte, error) {
	if len(message) < 21 || len(message) < 21+int(message[20]) {
		return nil, errors.New("no header")
	}
	salt, size, sender := message[:16], binary.BigEndian.Uint32(message[16:]), message[21:21+int(message[20])]
	sealed := message[21+len(sender):]
	if len(sealed) > int(size) {
		return nil, errors.New("more than one record")
	}
	public, err := ecdh.P256().NewPublicKey(sender)
	if err != nil {
		return nil, err
	}
	shared, err := b.Private.ECDH(public)
	if err != nil {
		return nil, err
	}
	derive := func(secret, salt []byte, info string, length int) []byte {
		key, err := hkdf.Key(sha256.New, secret, salt, info, length)
		if err != nil {
			panic(err)
		}
		return key
	}
	secret := derive(shared, b.Auth, "WebPush: info\x00"+string(b.Private.PublicKey().Bytes())+string(sender), 32)
	block, err := aes.NewCipher(derive(secret, salt, "Content-Encoding: aes128gcm\x00", 16))
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	text, err := gcm.Open(nil, derive(secret, salt, "Content-Encoding: nonce\x00", 12), sealed, nil)
	if err != nil {
		return nil, err
	}
	end := strings.LastIndexByte(string(text), 2) // the mark of the last record, then only zeros
	if end < 0 || strings.Trim(string(text[end+1:]), "\x00") != "" {
		return nil, errors.New("no end")
	}
	return text[:end], nil
}

// Text is everything that a message may say. No names, for example.
type Text struct{ Kind, Call, Device, Language string }

// Message is what arrived for a browser, and what the push service itself sees of it.
type Message struct {
	Text
	To, TTL, Urgency string
	Length           int
}

// Service stands behind all the names of the push services. An address says for whom it is: https://HOST/NAME/NUMBER.
type Service struct {
	// Answers says what happens for a browser instead of 201, for all requests that begin after it was set. It may take its time.
	Answers func(name string) (status int, header http.Header)
	// Public is the key that every message has to be signed with.
	Public string

	t        testing.TB
	address  string
	mu       sync.Mutex
	browsers map[string]Browser
	arrived  []Message
}

func NewService(t testing.TB) *Service {
	s := &Service{t: t, browsers: map[string]Browser{}}
	server := httptest.NewTLSServer(http.HandlerFunc(s.receive))
	t.Cleanup(server.Close)
	s.address = server.Listener.Addr().String()
	return s
}

// Transport leads every name to this service.
func (s *Service) Transport() http.RoundTripper {
	return &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "tcp", s.address)
		},
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // it has no certificate for the names of others
	}
}

// Subscribe opens a browser that listens under a name.
func (s *Service) Subscribe(name string) store.Push {
	private, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		s.t.Fatal(err)
	}
	browser := Browser{private, make([]byte, 16)}
	rand.Read(browser.Auth)
	s.mu.Lock()
	path := fmt.Sprintf("/%s/%d", name, len(s.browsers)) // never the same one again
	s.browsers[path] = browser
	s.mu.Unlock()
	encode := base64.RawURLEncoding.EncodeToString
	return store.Push{Endpoint: "https://fcm.googleapis.com" + path, P256dh: encode(private.PublicKey().Bytes()),
		Auth: encode(browser.Auth), Language: "en"}
}

func (s *Service) receive(w http.ResponseWriter, r *http.Request) {
	name := strings.Split(r.URL.Path, "/")[1]
	if s.Answers != nil {
		if status, header := s.Answers(name); status != 0 {
			for key := range header {
				w.Header().Set(key, header.Get(key))
			}
			w.WriteHeader(status)
			return
		}
	}
	if err := s.signed(r); err != nil {
		s.t.Errorf("signature: %v", err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	m := Message{To: name, TTL: r.Header.Get("TTL"), Urgency: r.Header.Get("Urgency"), Length: len(body)}
	if r.Method != "POST" || r.Header.Get("Content-Encoding") != "aes128gcm" || r.Header.Get("Topic") != "" {
		s.t.Errorf("%s with %v", r.Method, r.Header)
	}
	text, err := s.browsers[r.URL.Path].Open(body)
	if err == nil {
		strict := json.NewDecoder(bytes.NewReader(text))
		strict.DisallowUnknownFields()
		err = strict.Decode(&m.Text)
	}
	if err != nil {
		s.t.Errorf("message: %v", err)
	}
	s.arrived = append(s.arrived, m)
	w.WriteHeader(http.StatusCreated)
}

// signed checks the signature of RFC 8292.
func (s *Service) signed(r *http.Request) error {
	var token, key string
	if _, err := fmt.Sscanf(strings.ReplaceAll(r.Header.Get("Authorization"), ",", " "), "vapid t=%s k=%s", &token, &key); err != nil {
		return err
	}
	if key != s.Public {
		return errors.New("signed by somebody else")
	}
	public, err := base64.RawURLEncoding.DecodeString(key)
	if err != nil {
		return err
	}
	signer, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), public)
	if err != nil {
		return err
	}
	claims := jwt.RegisteredClaims{}
	if _, err := jwt.ParseWithClaims(token, &claims, func(*jwt.Token) (any, error) { return signer, nil },
		jwt.WithValidMethods([]string{"ES256"}), jwt.WithAudience("https://"+r.Host), jwt.WithExpirationRequired()); err != nil {
		return err
	}
	if time.Until(claims.ExpiresAt.Time) > 24*time.Hour || !strings.HasPrefix(claims.Subject, "https://") {
		return fmt.Errorf("claims %+v", claims)
	}
	return nil
}

// Arrived returns what came since the last question, once there are so many.
func (s *Service) Arrived(count int) []Message {
	s.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		s.mu.Lock()
		if len(s.arrived) >= count || time.Now().After(deadline) {
			break
		}
		s.mu.Unlock()
		time.Sleep(5 * time.Millisecond)
	}
	s.mu.Unlock()
	time.Sleep(50 * time.Millisecond) // for one too many
	s.mu.Lock()
	defer s.mu.Unlock()
	all := s.arrived
	s.arrived = nil
	if len(all) != count {
		s.t.Errorf("%d messages arrived, want %d: %+v", len(all), count, all)
	}
	return all
}
