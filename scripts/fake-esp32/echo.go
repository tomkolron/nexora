package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// publication is one MQTT message the simulator sends back in response to a
// command, standing in for what real firmware would report after acting.
type publication struct {
	topic   string
	payload string
}

// acFields are the individual state topics an AC reports back, in the order the
// app reads them. Mirrors AcState in shared/ui/src/lib/ac.ts.
var acFields = []string{"power", "temp", "mode", "fan", "swing"}

// commandEchoes maps an incoming command topic to the state messages a real
// device would publish in reply. Returns nil for anything that isn't a command.
//
// Most widgets are a straight "<suffix>_cmd" → "<suffix>" echo. An AC is the
// exception: it sends its whole desired state as one JSON ac_cmd (one IR frame,
// one beep on real hardware), so echoing that payload back untouched would
// leave the app displaying nothing — it reads the individual power/temp/mode/
// fan/swing topics. Unpack it the way real firmware does.
func commandEchoes(topic, payload string) ([]publication, error) {
	if base, ok := strings.CutSuffix(topic, "/ac_cmd"); ok {
		var state map[string]any
		if err := json.Unmarshal([]byte(payload), &state); err != nil {
			return nil, fmt.Errorf("bad ac_cmd payload: %w", err)
		}
		var out []publication
		for _, field := range acFields {
			v, ok := state[field]
			if !ok {
				continue
			}
			out = append(out, publication{topic: base + "/" + field, payload: scalarString(v)})
		}
		return out, nil
	}

	if stateTopic, ok := strings.CutSuffix(topic, "_cmd"); ok {
		return []publication{{topic: stateTopic, payload: payload}}, nil
	}
	return nil, nil
}

// scalarString renders a JSON value the way a device would put it on the wire:
// notably 22 rather than the 22.000000 that %v gives a float64.
func scalarString(v any) string {
	if f, ok := v.(float64); ok {
		return strconv.FormatFloat(f, 'f', -1, 64)
	}
	return fmt.Sprintf("%v", v)
}
