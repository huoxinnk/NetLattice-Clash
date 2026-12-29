package main

import (
	"fmt"
	"log"
	"os"
)

const usageText = `NetLattice Clash %s

Usage:
  netlattice-clash ui <command> ...   KernelSU WebUI JSON commands
  netlattice-clash daemon             Run the background controller
  netlattice-clash shutdown           Stop controller and Mihomo
  netlattice-clash version            Print version information
`

func main() {
	applyDeviceTimeZone()
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	log.SetOutput(os.Stderr)
	if len(os.Args) < 2 {
		fmt.Fprintf(os.Stderr, usageText, Version)
		os.Exit(2)
	}
	switch os.Args[1] {
	case "ui":
		os.Exit(runUI(os.Args[2:]))
	case "daemon":
		if err := runDaemon(); err != nil {
			log.Printf("daemon exited with error: %v", err)
			os.Exit(1)
		}
	case "shutdown":
		os.Exit(runShutdown())
	case "version":
		fmt.Printf("NetLattice Clash %s\nMihomo %s\n", Version, BundledMihomo)
	default:
		fmt.Fprintf(os.Stderr, usageText, Version)
		os.Exit(2)
	}
}
