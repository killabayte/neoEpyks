package main

import (
	"cmp"
	"errors"
	"flag"
	"fmt"
	"net/url"
	"os"
	"text/tabwriter"

	"github.com/killabayte/neoEpyks/internal/store"
)

const defaultDB = "neoepyks.db"

func invite(args []string) error {
	flags := flag.NewFlagSet("invite", flag.ExitOnError)
	db := flags.String("db", defaultDB, "file of the running server")
	base := flags.String("url", cmp.Or(os.Getenv("NEOD_URL"), "http://localhost:8080"), "address people open, also from NEOD_URL")
	language := flags.String("language", "", "first language of the pages, en or ru (default: the browser's)")
	account := flags.String("account", "", "add a browser to this person instead of inviting somebody new")
	flags.Parse(args)

	address, err := url.Parse(*base)
	if err != nil || address.Host == "" || address.JoinPath("/").Path != "/" {
		return fmt.Errorf("-url %q is not the address of a server", *base)
	}
	// Browsers keep the session only over HTTPS, or on the same computer.
	home := address.Hostname()
	if local := home == "localhost" || home == "127.0.0.1"; address.Scheme != "https" && !local {
		return errors.New("-url must begin with https://")
	}
	if *language != "" && *language != "en" && *language != "ru" {
		return errors.New("-language is en or ru")
	}

	household, err := store.Open(*db)
	if err != nil {
		return err
	}
	defer household.Close()
	token, err := household.Invite(home, *account)
	if err != nil {
		return err
	}
	// Opening the page does not send the fragment, so the secret reaches neither logs nor link previews.
	fragment := "invite=" + token
	if *account != "" {
		fragment += "&device=1"
	}
	if *language != "" {
		fragment += "&language=" + *language
	}
	fmt.Printf("%s://%s/#%s\n", address.Scheme, address.Host, fragment)
	return nil
}

func revoke(args []string) error {
	flags := flag.NewFlagSet("revoke", flag.ExitOnError)
	db := flags.String("db", defaultDB, "file of the running server")
	flags.Parse(args)

	household, err := store.Open(*db)
	if err != nil {
		return err
	}
	defer household.Close()
	if flags.NArg() > 0 {
		for _, device := range flags.Args() {
			if err := household.Revoke(device); err != nil {
				return fmt.Errorf("%s: %w", device, err)
			}
		}
		return nil
	}
	table := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(table, "NAME\tACCOUNT\tDEVICE\tJOINED\t")
	err = household.EachDevice(func(p store.Person, d store.Device) {
		state := ""
		if d.Revoked {
			state = "revoked"
		}
		fmt.Fprintf(table, "%s\t%s\t%s\t%s\t%s\n", p.Name, p.ID, d.ID, d.Joined.Format("2006-01-02 15:04"), state)
	})
	return errors.Join(err, table.Flush())
}
