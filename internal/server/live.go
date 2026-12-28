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

// A page takes a line that is silent for much longer than this for dead.
var aliveEvery = 20 * time.Second

// hub tells open pages that something changed. It says no more than that, a page then asks for what it shows.
type hub struct {
	mu    sync.Mutex
	pages map[chan struct{}]string // account
}

func (h *hub) enter(account string) (changed chan struct{}, leave func()) {
	// With room for one, news that nobody took yet become one, and a slow page holds up nobody.
	changed = make(chan struct{}, 1)
	changed <- struct{}{} // what happened before the page was here
	h.mu.Lock()
	defer h.mu.Unlock()
	h.pages[changed] = account
	return changed, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.pages, changed)
	}
}

func (h *hub) tell(concerns func(account string) bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for changed, account := range h.pages {
		if concerns(account) {
			select {
			case changed <- struct{}{}:
			default:
			}
		}
	}
}

// live says "changed" to a page whenever it should ask again, and "alive" in between. The page says nothing.
func (p people) live(w http.ResponseWriter, r *http.Request, me store.Session) {
	conn, err := websocket.Accept(w, r, nil) // refuses the pages of other websites
	if err != nil {
		return
	}
	defer conn.CloseNow()
	gone := conn.CloseRead(r.Context())
	changed, leave := p.hub.enter(me.ID)
	defer leave()
	alive := time.NewTicker(aliveEvery)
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
		ctx, cancel := context.WithTimeout(gone, 10*time.Second)
		err := conn.Write(ctx, websocket.MessageText, []byte(word))
		cancel()
		if err != nil {
			return
		}
	}
}
