package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

// Pulls a whole account's devices straight from the backend so the TUI can
// start watching them without anyone copying UUIDs out of a Network tab. It
// signs in through /auth/dev-login, which only answers when the backend runs
// with NEXORA_DEV_LOGIN=true — i.e. a dev or demo stack, never production.

type meResponse struct {
	ID         string `json:"id"`
	Email      string `json:"email"`
	MqttSecret string `json:"mqtt_secret"`
}

type deviceResponse struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func discover(apiURL, email string) (config, error) {
	client := &http.Client{Timeout: 10 * time.Second}

	body, _ := json.Marshal(map[string]string{"email": email})
	resp, err := client.Post(apiURL+"/auth/dev-login", "application/json", bytes.NewReader(body))
	if err != nil {
		return config{}, fmt.Errorf("cannot reach %s — is the dev stack up? (%w)", apiURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return config{}, fmt.Errorf(
			"%s has dev login disabled — start the backend with NEXORA_DEV_LOGIN=true", apiURL)
	}
	if resp.StatusCode != http.StatusOK {
		return config{}, fmt.Errorf("dev-login failed: %s", statusBody(resp))
	}
	var login struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&login); err != nil {
		return config{}, fmt.Errorf("unreadable dev-login response: %w", err)
	}

	var me meResponse
	if err := getJSON(client, apiURL+"/users/me", login.Token, &me); err != nil {
		return config{}, err
	}
	var devices []deviceResponse
	if err := getJSON(client, apiURL+"/devices", login.Token, &devices); err != nil {
		return config{}, err
	}
	if len(devices) == 0 {
		return config{}, fmt.Errorf(
			"%s has no devices yet — run: node scripts/seed-demo/seed.mjs", email)
	}

	cfg := config{
		UserID:      me.ID,
		MqttSecret:  me.MqttSecret,
		DeviceNames: make(map[string]string, len(devices)),
	}
	for _, d := range devices {
		cfg.DeviceIDs = append(cfg.DeviceIDs, d.ID)
		cfg.DeviceNames[d.ID] = d.Name
	}
	return cfg, nil
}

func getJSON(client *http.Client, url, token string, out any) error {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("GET %s: %w", url, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: %s", url, statusBody(resp))
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return fmt.Errorf("GET %s: unreadable response: %w", url, err)
	}
	return nil
}

func statusBody(resp *http.Response) string {
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
	if len(b) == 0 {
		return resp.Status
	}
	return fmt.Sprintf("%s: %s", resp.Status, bytes.TrimSpace(b))
}
