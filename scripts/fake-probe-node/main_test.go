package main

import "testing"

func TestTransition(t *testing.T) {
	cases := []struct {
		name              string
		known, was, found bool
		want              change
	}{
		// The reassurance case: start the tool, first probe sees the phone.
		{"first sighting announces itself", false, false, true, appeared},
		// The one that matters: this is the moment a departure begins.
		{"was there, now gone", true, true, false, vanished},
		{"came back", true, false, true, appeared},
		// A phone that misses one probe is ordinary. Announcing every miss
		// would bury the transition that means something.
		{"still there", true, true, true, unchanged},
		{"still gone", true, false, false, unchanged},
		// Never seen and still not seen: nothing was lost, so nothing happened.
		{"first miss is not a disappearance", false, false, false, unchanged},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := transition(c.known, c.was, c.found); got != c.want {
				t.Errorf("transition(known=%v, was=%v, found=%v) = %v, want %v",
					c.known, c.was, c.found, got, c.want)
			}
		})
	}
}

// macOS prints ARP entries with unpadded octets. The backend's parser requires
// exactly twelve hex digits, so an unpadded address is rejected outright and
// every probe reports the phone missing — a failure that looks exactly like a
// phone that left.
func TestNormalizeMAC(t *testing.T) {
	cases := map[string]string{
		"10:0:3b:b0:f0:a4":  "10:00:3b:b0:f0:a4",
		"c:4e:a0:68:5f:84":  "0c:4e:a0:68:5f:84",
		"58:FC:20:80:A7:EF": "58:fc:20:80:a7:ef",
		"5e:54:f3:c2:a4:42": "5e:54:f3:c2:a4:42",
		"":                  "",
		"not:a:mac":         "",
		"1:2:3:4:5:6:7":     "",
	}
	for in, want := range cases {
		if got := normalizeMAC(in); got != want {
			t.Errorf("normalizeMAC(%q) = %q, want %q", in, got, want)
		}
	}
}

// Every modern phone sets the locally-administered bit on the address it
// invents per network, which is what floats it to the top of the picker.
func TestRandomized(t *testing.T) {
	if !randomized("5e:54:f3:c2:a4:42") {
		t.Error("5e:… has bit 1 of the first octet set and should read as randomized")
	}
	if randomized("58:fc:20:80:a7:ef") {
		t.Error("58:… is a burned-in vendor address and should not")
	}
	if randomized("0c:4e:a0:68:5f:84") {
		t.Error("0c:… is a burned-in vendor address and should not")
	}
}

func TestLastOctet(t *testing.T) {
	if got := lastOctet("192.168.1.36"); got != 36 {
		t.Errorf("lastOctet = %d, want 36", got)
	}
	// The ordering this exists for: text sorting puts .243 before .36.
	if !(lastOctet("192.168.1.36") < lastOctet("192.168.1.243")) {
		t.Error("hosts must order numerically, or the picker list reads out of order")
	}
	if got := lastOctet("nonsense"); got != -1 {
		t.Errorf("lastOctet of a non-address = %d, want -1", got)
	}
}

func TestInRange(t *testing.T) {
	if !inRange("192.168.1.55", "192.168.1.", 1, 254) {
		t.Error("an address inside the swept range should be reported")
	}
	if inRange("192.168.1.55", "192.168.1.", 60, 254) {
		t.Error("an address below the first octet asked for should not be")
	}
	// A second interface's neighbours must not leak into the answer.
	if inRange("10.0.0.55", "192.168.1.", 1, 254) {
		t.Error("an address on another subnet should not be reported")
	}
}
