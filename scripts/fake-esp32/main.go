// fake-esp32-tui is a local dev stand-in for real ESP32 hardware: a terminal
// UI that can watch several simulated devices at once, so you can exercise
// Nexora's multi-device compile targets without any physical boards.
//
// It does not emulate firmware — no state machine, no OTA. It just replies to
// ping with pong (so the app shows the device online) and echoes any
// "<suffix>_cmd" message back as "<suffix>" (so widgets update as if a real
// device confirmed the command). An AC's consolidated "ac_cmd" JSON is unpacked
// into the individual power/temp/mode/fan/swing topics the app reads back.
//
// Usage:
//
//	go run .                 # saved config, or prompts on first run
//	go run . -discover       # pull every device on the demo account and watch them
//	go run . -discover -email me@example.com -api http://localhost:8080
//
// -discover signs in through /auth/dev-login (dev/demo backends only, see
// NEXORA_DEV_LOGIN) and watches every device on the account — pair it with
// scripts/seed-demo to get a controllable home in two commands. Otherwise the
// tool prompts for your Nexora user id and MQTT secret (both from the
// GET /users/me response) and the device ids to watch, saving them locally
// (see config.go) so later runs skip straight to the dashboard.
package main

import (
	"flag"
	"fmt"
	"os"

	tea "github.com/charmbracelet/bubbletea"
)

func main() {
	var (
		doDiscover = flag.Bool("discover", false, "load every device on the account from the backend")
		email      = flag.String("email", "admin@demo.com", "account to load with -discover")
		apiURL     = flag.String("api", "http://localhost:8080", "backend base URL for -discover")
	)
	flag.Parse()

	cfg := loadConfig()
	if *doDiscover {
		discovered, err := discover(*apiURL, *email)
		if err != nil {
			fmt.Fprintln(os.Stderr, "discover:", err)
			os.Exit(1)
		}
		cfg = discovered
		if err := saveConfig(cfg); err != nil {
			fmt.Fprintln(os.Stderr, "warning: could not save config:", err)
		}
		fmt.Printf("discovered %d device(s) for %s\n", len(cfg.DeviceIDs), *email)
	}

	p := tea.NewProgram(initialModel(cfg), tea.WithAltScreen())
	if _, err := p.Run(); err != nil {
		fmt.Println("Error:", err)
		os.Exit(1)
	}
}
