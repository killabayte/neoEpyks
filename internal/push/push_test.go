package push_test

import (
	"crypto/ecdh"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/push/pushtest"
	"github.com/killabayte/neoEpyks/internal/store"
)

// The example of RFC 8291, section 5. If the browser of our tests can read it, it can judge what we send.
func TestTheBrowserOfTheTestsReadsTheExampleOfTheStandard(t *testing.T) {
	decode := func(text string) []byte {
		all, err := base64.RawURLEncoding.DecodeString(text)
		if err != nil {
			t.Fatal(err)
		}
		return all
	}
	private, err := ecdh.P256().NewPrivateKey(decode("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"))
	if err != nil {
		t.Fatal(err)
	}
	text, err := pushtest.Browser{Private: private, Auth: decode("BTBZMqHH6r4Tts7J_aSIgg")}.Open(decode(
		"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_" +
			"yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"))
	if string(text) != "When I grow up, I want to be a watermelon" || err != nil {
		t.Errorf("%q, %v", text, err)
	}
}

func household(t *testing.T) (*pushtest.Service, *push.Sender) {
	t.Helper()
	service := pushtest.NewService(t)
	keys, err := push.NewKeys()
	if err != nil {
		t.Fatal(err)
	}
	service.Public = keys.Public
	return service, push.New(keys, "https://example.org", service.Transport())
}

// send waits for the result.
func send(sender *push.Sender, to store.Push, message string, needed time.Duration) error {
	done := make(chan error, 1)
	if err := sender.Send(to, []byte(message), time.Now().Add(needed), func(err error) { done <- err }); err != nil {
		return err
	}
	return <-done
}

func TestAMessageArrivesOnlyWhileSomebodyNeedsIt(t *testing.T) {
	service, sender := household(t)
	browser := service.Subscribe("a")
	if err := send(sender, browser, `{"kind":"ring"}`, 20500*time.Millisecond); err != nil {
		t.Fatal(err)
	}
	if got := service.Arrived(1)[0]; got.Kind != "ring" || got.TTL != "20" || got.Urgency != "high" {
		t.Errorf("%+v", got)
	}
	if err := send(sender, browser, "{}", 900*time.Millisecond); err == nil {
		t.Error("sent although the push service could not even keep it for a second")
	}
	service.Arrived(0)
}

func TestWhatAPushServiceAnswers(t *testing.T) {
	for _, c := range []struct {
		status   int
		location string
		want     string
	}{
		{404, "", push.ErrGone.Error()},
		{410, "", push.ErrGone.Error()},
		{307, "https://fcm.googleapis.com/elsewhere", "the push service answers 307"},
		{307, "https://fcm.googleapis.com/%zz-secret", "the push service cannot be reached"},
		{401, "", "the push service answers 401"},
		{413, "", "the push service answers 413"},
		{429, "", "the push service answers 429"},
		{500, "", "the push service answers 500"},
	} {
		service, sender := household(t)
		service.Answers = func(name string) (int, http.Header) {
			if name == "elsewhere" {
				t.Error("went where a push service pointed")
			}
			return c.status, http.Header{"Location": {c.location}}
		}
		if err := send(sender, service.Subscribe("a"), "{}", time.Minute); err == nil || err.Error() != c.want {
			t.Errorf("%d %s: %v, want %s", c.status, c.location, err, c.want)
		}
	}
}

// Errors go into the log.
func TestAnErrorDoesNotTellTheAddressOfABrowser(t *testing.T) {
	keys, _ := push.NewKeys()
	sender := push.New(keys, "https://example.org", failing{})
	if err := send(sender, pushtest.NewService(t).Subscribe("secret"), "{}", time.Minute); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("%v", err)
	}
}

type failing struct{}

func (failing) RoundTrip(r *http.Request) (*http.Response, error) {
	return nil, fmt.Errorf("no network for %s", r.URL)
}

func TestWhatDoesNotFitIsNotKeptForLater(t *testing.T) {
	service, sender := household(t)
	hold := make(chan struct{})
	release := sync.OnceFunc(func() { close(hold) })
	defer release()
	service.Answers = func(name string) (int, http.Header) {
		if name == "slow" {
			<-hold
			return 500, nil
		}
		return 0, nil
	}
	slow, browser := service.Subscribe("slow"), service.Subscribe("a")
	var all sync.WaitGroup
	for i := range 100 {
		all.Add(1)
		if err := sender.Send(slow, []byte("{}"), time.Now().Add(time.Minute), func(error) { all.Done() }); err != nil {
			t.Fatalf("message %d: %v", i+1, err)
		}
	}
	err := sender.Send(browser, []byte("{}"), time.Now().Add(time.Minute), func(error) { t.Error("it was sent after all") })
	if err == nil || !strings.Contains(err.Error(), "too many") {
		t.Errorf("%v", err)
	}
	release()
	all.Wait()
	if err := send(sender, browser, "{}", time.Minute); err != nil {
		t.Errorf("afterwards: %v", err)
	}
	service.Arrived(1)
}

func TestAMessageThatHasWaitedIsNeededForLess(t *testing.T) {
	service, sender := household(t)
	browser, until := service.Subscribe("a"), time.Now().Add(2900*time.Millisecond)
	for _, want := range []string{"2", "1"} {
		if err := push.SendLate(sender, browser, []byte("{}"), until); err != nil {
			t.Fatal(err)
		}
		if got := service.Arrived(1)[0].TTL; got != want {
			t.Errorf("needed for %s seconds, want %s", got, want)
		}
		time.Sleep(time.Second)
	}
	if err := push.SendLate(sender, browser, []byte("{}"), until); err == nil || err.Error() != "too late" {
		t.Errorf("%v", err)
	}
}

func TestAPushServiceThatDoesNotAnswer(t *testing.T) {
	service, sender := household(t)
	release := make(chan struct{})
	defer close(release)
	service.Answers = func(string) (int, http.Header) { <-release; return 500, nil }
	if err := send(sender, service.Subscribe("a"), "{}", 1100*time.Millisecond); err == nil || err.Error() != "the push service does not answer" {
		t.Errorf("%v", err)
	}
}

func TestOnlyKnownPushServices(t *testing.T) {
	good := pushtest.NewService(t).Subscribe("a")
	for endpoint, want := range map[string]bool{
		"https://fcm.googleapis.com/fcm/send/abc:def":                true,
		"https://wns2-par02p.notify.windows.com/w/?token=abc%2bdef":  true,
		"https://updates.push.services.mozilla.com/wpush/v2/abc":     true,
		"http://fcm.googleapis.com/fcm/send/abc":                     false,
		"https://fcm.googleapis.com:8443/fcm/send/abc":               false,
		"https://fcm.googleapis.com.example.org/fcm/send/abc":        false,
		"https://evilfcm.googleapis.com/fcm/send/abc":                false,
		"https://evilnotify.windows.com/w/":                          false,
		"https://user@fcm.googleapis.com/fcm/send/abc":               false,
		"https://example.org/?https://fcm.googleapis.com/fcm/send/a": false,
		"https://127.0.0.1/fcm":                                      false,
		"https://fcm.googleapis.com/fcm/send/abc#":                   false,
		"https://WNS2-par02p.notify.windows.com/w/?token=abc":        false,
		"HTTPS://fcm.googleapis.com/fcm/send/abc":                    false,
		"https://fcm.googleapis.com/fcm/send/abc#part":               false,
		"": false,
	} {
		to := good
		to.Endpoint = endpoint
		if push.Valid(to) != want {
			t.Errorf("%q: want %v", endpoint, want)
		}
	}
	for name, spoil := range map[string]func(*store.Push){
		"line break":        func(p *store.Push) { p.Auth = p.Auth[:4] + "\n" + p.Auth[4:] },
		"padding":           func(p *store.Push) { p.P256dh += "=" },
		"short secret":      func(p *store.Push) { p.Auth = p.Auth[:8] },
		"no secret":         func(p *store.Push) { p.Auth = "" },
		"no key":            func(p *store.Push) { p.P256dh = "" },
		"key off the curve": func(p *store.Push) { p.P256dh = "BA" + strings.Repeat("A", 85) },
	} {
		to := good
		if spoil(&to); push.Valid(to) {
			t.Error(name)
		}
	}
}
