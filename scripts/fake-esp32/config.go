package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// config is persisted locally so you don't have to retype credentials or
// re-add the same devices every time you start the tool.
type config struct {
	UserID     string   `json:"user_id"`
	MqttSecret string   `json:"mqtt_secret"`
	DeviceIDs  []string `json:"device_ids"`
	// Display names, keyed by device id. Only -discover fills this in; devices
	// added by hand are shown by id, as before.
	DeviceNames map[string]string `json:"device_names,omitempty"`
}

func configPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "nexora-fake-esp32", "config.json"), nil
}

// loadConfig returns a zero-value config on any error (missing file, first
// run, unreadable JSON) — the caller falls back to prompting interactively.
func loadConfig() config {
	path, err := configPath()
	if err != nil {
		return config{}
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return config{}
	}
	var cfg config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return config{}
	}
	return cfg
}

// saveConfig writes with owner-only permissions since it contains the MQTT secret.
func saveConfig(cfg config) error {
	path, err := configPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}
