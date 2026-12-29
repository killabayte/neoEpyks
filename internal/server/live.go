package server

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/killabayte/neoEpyks/internal/store"
)

// pace is how long things take. Tests are in a hurry.
type pace struct {
	alive time.Duration // between two signs of life, a page takes a line that is silent for much longer for dead
	pong  time.Duration // for a page to take a word or to answer
	ring  time.Duration // until a call counts as missed
	miss  time.Duration // for a page that is loaded again, or a phone between two networks, to come back to its call
	check time.Duration // between two looks at a call
}

var usual = pace{alive: 20 * time.Second, pong: 10 * time.Second, ring: 30 * time.Second, miss: 30 * time.Second, check: time.Second}

// hub tells open pages that something changed. It says no more than that, a page then asks for what it shows.
type hub struct {
	mu    sync.Mutex
	pages map[chan struct{}]page
}

type page struct{ account, id string }

func (h *hub) enter(p page) (changed chan struct{}, leave func()) {
	// With room for one, news that nobody took yet become one, and a slow page holds up nobody.
	changed = make(chan struct{}, 1)
	changed <- struct{}{} // what happened before the page was here
	h.mu.Lock()
	defer h.mu.Unlock()
	h.pages[changed] = p
	return changed, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.pages, changed)
	}
}

func (h *hub) tell(concerns func(account string) bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for changed, page := range h.pages {
		if concerns(page.account) {
			select {
			case changed <- struct{}{}:
			default:
			}
		}
	}
}

// shows tells whether a page is connected.
func (h *hub) shows(id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, page := range h.pages {
		if page.id == id {
			return true
		}
	}
	return false
}

// live says "changed" to a page whenever it should ask again, and "alive" in between. The page says nothing.
func (p people) live(w http.ResponseWriter, r *http.Request, me store.Session) {
	conn, err := websocket.Accept(w, r, nil) // refuses the pages of other websites
	if err != nil {
		return
	}
	defer conn.CloseNow()
	gone := conn.CloseRead(r.Context())
	p.tick()
	changed, leave := p.hub.enter(page{me.ID, r.URL.Query().Get("page")})
	defer func() {
		p.tick()
		leave()
	}()
	alive := time.NewTicker(p.pace.alive)
	defer alive.Stop()
	for {
		word := "changed"
		select {
		case <-gone.Done():
			return
		case <-changed:
		case <-alive.C:
			word = "alive"
			// `neod revoke` is another process.
			cookie, _ := r.Cookie(sessionCookie)
			if _, err := p.store.Who(cookie.Value); errors.Is(err, store.ErrNoSession) {
				conn.Close(websocket.StatusPolicyViolation, "signed out")
				return
			}
		}
		ctx, cancel := context.WithTimeout(gone, p.pace.pong)
		err := conn.Write(ctx, websocket.MessageText, []byte(word))
		if err == nil && word == "alive" {
			err = conn.Ping(ctx) // a dead line takes words for a long time, but does not answer
		}
		cancel()
		if err != nil {
			return
		}
	}
}
