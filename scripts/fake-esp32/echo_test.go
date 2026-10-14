package main

import "testing"

func TestCommandEchoes(t *testing.T) {
	const dev = "home/user-1/devices/dev-1"

	tests := []struct {
		name    string
		topic   string
		payload string
		want    []publication
	}{
		{
			name:    "toggle echoes state back",
			topic:   dev + "/ceiling_light_cmd",
			payload: "ON",
			want:    []publication{{dev + "/ceiling_light", "ON"}},
		},
		{
			name:    "dimmer echoes brightness back",
			topic:   dev + "/floor_lamp_cmd",
			payload: "65",
			want:    []publication{{dev + "/floor_lamp", "65"}},
		},
		{
			name:    "rgb echoes hex back",
			topic:   dev + "/led_strip_cmd",
			payload: "#7C5CFF",
			want:    []publication{{dev + "/led_strip", "#7C5CFF"}},
		},
		{
			name:    "tv sub-topic echoes back",
			topic:   dev + "/tv/power_cmd",
			payload: "OFF",
			want:    []publication{{dev + "/tv/power", "OFF"}},
		},
		{
			// The app displays ac/power, ac/temp, … — never ac itself — so the
			// consolidated command has to be split or the widget shows nothing.
			name:    "ac command expands into its state topics",
			topic:   dev + "/ac/ac_cmd",
			payload: `{"power":"ON","temp":22,"mode":"Cool","fan":"Auto","swing":"Both"}`,
			want: []publication{
				{dev + "/ac/power", "ON"},
				{dev + "/ac/temp", "22"}, // not 22.000000
				{dev + "/ac/mode", "Cool"},
				{dev + "/ac/fan", "Auto"},
				{dev + "/ac/swing", "Both"},
			},
		},
		{
			name:    "partial ac command only reports the fields it carries",
			topic:   dev + "/ac/ac_cmd",
			payload: `{"power":"OFF"}`,
			want:    []publication{{dev + "/ac/power", "OFF"}},
		},
		{
			name:    "state topics are not echoed",
			topic:   dev + "/temperature",
			payload: "22.4",
			want:    nil,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := commandEchoes(tc.topic, tc.payload)
			if err != nil {
				t.Fatalf("commandEchoes(%q) returned error: %v", tc.topic, err)
			}
			if len(got) != len(tc.want) {
				t.Fatalf("got %d publication(s) %v, want %d %v", len(got), got, len(tc.want), tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Errorf("publication %d = %v, want %v", i, got[i], tc.want[i])
				}
			}
		})
	}
}

func TestCommandEchoesRejectsMalformedAc(t *testing.T) {
	if _, err := commandEchoes("home/u/devices/d/ac/ac_cmd", "not json"); err == nil {
		t.Fatal("expected an error for a malformed ac_cmd payload, got nil")
	}
}
