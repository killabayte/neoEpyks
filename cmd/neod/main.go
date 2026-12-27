// Command neod is the neoEpyks household server.
package main

import (
	"context"
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/killabayte/neoEpyks/internal/media"
	"github.com/killabayte/neoEpyks/internal/server"
	"github.com/killabayte/neoEpyks/internal/store"
	"github.com/killabayte/neoEpyks/web"
)

const usage = `usage:
  neod serve [-db FILE] [-listen ADDRESS] [-livekit URL]
        run the server
  neod invite [-db FILE] [-url URL] [-language en|ru] [-account ID]
        print a link that lets one browser in, once, within seven days
  neod revoke [-db FILE] [DEVICE...]
        sign a browser out for good, or list everybody with their browsers
  neod test-links [-url URL]
        print two short-lived links to one test call

LIVEKIT_API_KEY and LIVEKIT_API_SECRET must match the LiveKit server for test-links.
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
	case "test-links":
		err = testLinks(os.Args[2:])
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
	household, err := store.Create(*db)
	if err != nil {
		return err
	}
	defer household.Close()
	srv := &http.Server{
		Addr:              *listen,
		Handler:           server.New(web.Files(), household, target),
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

// testLinks is the temporary entrance of issue 1. Issue 9 replaces it with
// calls between enrolled people.
func testLinks(args []string) error {
	flags := flag.NewFlagSet("test-links", flag.ExitOnError)
	base := flags.String("url", "http://localhost:8080", "address people open")
	flags.Parse(args)

	key, secret := os.Getenv("LIVEKIT_API_KEY"), os.Getenv("LIVEKIT_API_SECRET")
	if key == "" || secret == "" {
		return errors.New("set LIVEKIT_API_KEY and LIVEKIT_API_SECRET")
	}
	room := "test-" + rand.Text()
	for _, name := range []string{"Alice", "Bob"} {
		token, err := media.Grant(key, secret, room, strings.ToLower(name), name)
		if err != nil {
			return err
		}
		// Opening the page does not send the fragment. The grant leaves the
		// browser only when the person joins.
		fmt.Printf("%s: %s/#%s\n", name, strings.TrimRight(*base, "/"), token)
	}
	return nil
}
