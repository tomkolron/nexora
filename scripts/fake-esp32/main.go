// fake-esp32-tui is a local dev stand-in for real ESP32 hardware: a terminal
// UI that can watch several simulated devices at once, so you can exercise
// Nexora's multi-device compile targets without any physical boards.
//
// It does not emulate firmware — no state machine, no OTA. It just replies to
// ping with pong (so the app shows the device online) and echoes any
// "<suffix>_cmd" message back as "<suffix>" (so widgets update as if a real
// device confirmed the command).
//
// Usage:
//
//	go run .
//
// On first run it prompts for your Nexora user id and MQTT secret (both from
// the GET /users/me response — Network tab in the web app, or Tauri
// devtools), then for device ids to watch. Everything is saved locally
// (see config.go) so later runs skip straight to the dashboard.
package main

import (
	"fmt"
	"os"

	tea "github.com/charmbracelet/bubbletea"
)

func main() {
	cfg := loadConfig()
	p := tea.NewProgram(initialModel(cfg), tea.WithAltScreen())
	if _, err := p.Run(); err != nil {
		fmt.Println("Error:", err)
		os.Exit(1)
	}
}
