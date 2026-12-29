//go:build windows

package main

import "errors"

func runDaemon() error {
	return errors.New("daemon requires Android/Linux")
}
