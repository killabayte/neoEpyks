// Command neod is the neoEpyks household server.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/push"
	"github.com/killabayte/neoEpyks/internal/server"
	"github.com/killabayte/neoEpyks/internal/store"
	"github.com/killabayte/neoEpyks/web"
)

const usage = `usage:
  neod serve [-db FILE] [-listen ADDRESS] [-livekit URL]
        run the server. LIVEKIT_API_KEY and LIVEKIT_API_SECRET are the keys of the LiveKit server
  neod invite [-db FILE] [-url URL] [-language en|ru] [-account ID]
        print a link that lets one browser in, once, within seven days
  neod revoke [-db FILE] [DEVICE...]
        sign a browser out, or list everybody with their browsers
  neod backup [-db FILE] COPY
        save the household in a new file, even while the server is running
  neod restore [-db FILE] COPY
        restore the household from COPY into a new database and cancel unused invitations
`

func main() {
	log.SetFlags(0)
	log.SetPrefix("neod: ")
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "serve":
		err = serve(os.Args[2:])
	case "invite":
		err = invite(os.Args[2:])
	case "revoke":
		err = revoke(os.Args[2:])
	case "backup":
		err = backup(os.Args[2:])
	case "restore":
		err = restore(os.Args[2:])
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		log.Fatal(err)
	}
}

func serve(args []string) error {
	flags := flag.NewFlagSet("serve", flag.ExitOnError)
	db := flags.String("db", defaultDB, "file with people and messages, created if missing")
	listen := flags.String("listen", "127.0.0.1:8080", "address to listen on")
	livekit := flags.String("livekit", "http://127.0.0.1:7880", "address of the LiveKit server")
	flags.Parse(args)

	target, err := url.Parse(*livekit)
	if err != nil || target.Host == "" {
		return fmt.Errorf("-livekit %q is not a URL", *livekit)
	}
	keys := media.Keys{Key: os.Getenv("LIVEKIT_API_KEY"), Secret: os.Getenv("LIVEKIT_API_SECRET")}
	if keys.Key == "" || keys.Secret == "" {
		return errors.New("set LIVEKIT_API_KEY and LIVEKIT_API_SECRET")
	}
	household, err := store.Create(*db)
	if err != nil {
		return err
	}
	defer household.Close()
	wakes, err := household.PushKeys(push.NewKeys)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Addr:              *listen,
		Handler:           server.New(web.Files(), household, target, keys, push.New(wakes, contact(os.Getenv("NEOD_URL")), http.DefaultTransport)),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	log.Printf("listening on http://%s, people in %s", *listen, *db)

	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	closing, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return srv.Shutdown(closing)
}

// contact is what the push services learn about this server, and nothing else that stands in its address. The local trial has
// none of its own.
func contact(address string) string {
	if home, err := url.Parse(address); err == nil && home.Scheme == "https" && home.Hostname() != "" {
		return "https://" + home.Host
	}
	return "https://localhost"
}
