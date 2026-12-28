package main

import (
	"errors"
	"flag"
	"fmt"

	"github.com/killabayte/neoEpyks/internal/store"
)

func backup(args []string) error {
	db, file, err := files("backup", "file of the running server", args)
	if err != nil {
		return err
	}
	sum, err := store.Backup(db, file)
	if err != nil {
		return err
	}
	fmt.Printf("Backed up to %s (people=%d, messages=%d)\n", file, sum.People, sum.Messages)
	return nil
}

func restore(args []string) error {
	db, file, err := files("restore", "file for the restored household, must not exist", args)
	if err != nil {
		return err
	}
	sum, err := store.Restore(file, db)
	if err != nil {
		return err
	}
	fmt.Printf("Restored to %s (people=%d, messages=%d)\n", db, sum.People, sum.Messages)
	return nil
}

func files(command, about string, args []string) (db, file string, err error) {
	flags := flag.NewFlagSet(command, flag.ExitOnError)
	flags.StringVar(&db, "db", defaultDB, about)
	flags.Parse(args)
	if flags.NArg() != 1 {
		return "", "", errors.New("give one name for the backup, after -db")
	}
	return db, flags.Arg(0), nil
}
