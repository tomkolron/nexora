// fake-probe-node stands in for an ESP32 running NexoraProbe, so presence
// detection can be exercised end to end without hardware.
//
// It speaks exactly the wire protocol in shared/nexora-types/src/presence.rs:
// it subscribes to every probe command addressed to any of your devices and
// answers on that device's reply topic. The ARP work is real — the Mac is on
// the same LAN as the phone, so the same offload behaviour the design depends
// on (a sleeping phone answers ARP while ignoring everything else) is what
// gets tested. What is *not* tested is the lwIP code inside NexoraProbe.cpp;
// that still needs a board.
//
// The terminal is the point. Every probe prints a line, every change in
// reachability prints a banner, and the backend's own verdict is echoed as it
// arrives, so a departure and a return can be watched happening.
//
// Usage:
//
//	go build -o fake-probe-node . && sudo -E ./fake-probe-node -uid <user-id>
//
// Root matters. Every probe flushes the target's ARP entry first, because a
// cached answer from ten minutes ago would report a phone that has already
// left — the same reason the firmware calls etharp_cleanup_netif() before
// every probe. Without root the flush is skipped and the results are worth
// very little; the tool says so loudly at startup.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

// Mirrors ProbeCmd. Both variants are decoded into one struct because the
// fields do not collide and a tagged union costs more here than it explains.
type probeCmd struct {
	Op        string `json:"op"`
	ReqID     uint32 `json:"req_id"`
	IP        string `json:"ip"`
	TimeoutMS uint16 `json:"timeout_ms"`
	First     uint8  `json:"first"`
	Last      uint8  `json:"last"`
}

type arpEntry struct {
	IP  string `json:"ip"`
	MAC string `json:"mac"`
}

type probeReply struct {
	ReqID   uint32     `json:"req_id"`
	Node    string     `json:"node"`
	Entries []arpEntry `json:"entries"`
}

// Matches a resolved line of `arp -an`, e.g.
//
//	? (192.168.1.47) at 10:0:3b:b0:f0:a4 on en0 ifscope [ethernet]
//
// Unresolved entries print "(incomplete)" where the address goes and are
// skipped by the same pattern.
var arpLine = regexp.MustCompile(`\(([0-9.]+)\) at ([0-9a-fA-F:]+)`)

// The ARP table caps replies at the same size the firmware's does, so the
// backend's chunk accumulation is exercised rather than bypassed.
const sweepChunk = 8

// How long one cycle's result is reused.
//
// The backend fans a single probe out to every node, so one cycle arrives here
// as several commands sharing a req_id. Without this they would each redo the
// same lookup and print the same line, turning one event into four.
const cycleReuse = 15 * time.Second

// Silence longer than this means the backend is not asking for anything, which
// looks identical to a broken node until someone says otherwise.
const quietWarnAfter = 90 * time.Second

func main() {
	var (
		broker  = flag.String("broker", "tcp://localhost:1883", "MQTT broker URL")
		uid     = flag.String("uid", "", "Nexora user id (the <uid> in home/<uid>/...)")
		user    = flag.String("user", os.Getenv("MQTT_USER"), "MQTT username")
		pass    = flag.String("pass", os.Getenv("MQTT_PASSWORD"), "MQTT password")
		verbose = flag.Bool("v", false, "also log the duplicate commands of each fan-out")
	)
	flag.Parse()

	if *uid == "" {
		fmt.Fprintln(os.Stderr, "-uid is required. Find it in the backend log line")
		fmt.Fprintln(os.Stderr, "  [presence] pairing failed for <uid> ...")
		fmt.Fprintln(os.Stderr, "or in the users table.")
		os.Exit(2)
	}
	if *user == "" || *pass == "" {
		fmt.Fprintln(os.Stderr, "MQTT credentials missing. Either pass -user/-pass or run with:")
		fmt.Fprintln(os.Stderr, "  set -a; . ./.env.development; set +a")
		os.Exit(2)
	}

	n := &node{
		uid:     *uid,
		root:    os.Geteuid() == 0,
		verbose: *verbose,
		cache:   map[uint32]cycle{},
		seen:    map[string]bool{},
	}

	iface, localIP := primaryInterface()
	banner("fake probe node", fmt.Sprintf("probing from %s on %s", localIP, iface))
	if !n.root {
		fmt.Println(red("  NOT RUNNING AS ROOT — the ARP cache cannot be flushed."))
		fmt.Println(red("  macOS holds entries for ~20 minutes, so a phone that has left"))
		fmt.Println(red("  will keep resolving and presence will never go away."))
		fmt.Println(red("  Re-run with sudo for results that mean anything."))
		fmt.Println()
	}

	opts := mqtt.NewClientOptions().
		AddBroker(*broker).
		SetClientID(fmt.Sprintf("fake-probe-node-%d", os.Getpid())).
		SetUsername(*user).
		SetPassword(*pass).
		SetAutoReconnect(true).
		SetConnectTimeout(5 * time.Second)

	cmdFilter := fmt.Sprintf("home/%s/devices/+/probe/cmd", *uid)
	// The backend's own verdict, echoed here so the whole chain is visible in
	// one place: what the node saw, and what the state machine made of it.
	stateFilter := fmt.Sprintf("home/%s/presence/+/state", *uid)

	opts.SetOnConnectHandler(func(c mqtt.Client) {
		if t := c.Subscribe(cmdFilter, 0, n.onCommand); t.Wait() && t.Error() != nil {
			fmt.Println(red("subscribe failed: " + t.Error().Error()))
			os.Exit(1)
		}
		if t := c.Subscribe(stateFilter, 0, n.onPresence); t.Wait() && t.Error() != nil {
			fmt.Println(red("subscribe failed: " + t.Error().Error()))
			os.Exit(1)
		}
		event(cyan("connected"), "answering probes for every device on this account")
		event(dim("waiting"), dim("nothing happens until a phone is paired and the automation is on"))
	})

	client := mqtt.NewClient(opts)
	if t := client.Connect(); t.Wait() && t.Error() != nil {
		fmt.Println(red(fmt.Sprintf("could not connect to %s: %v", *broker, t.Error())))
		os.Exit(1)
	}
	n.client = client
	go n.watchForSilence()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	<-sig
	fmt.Println()
	event(dim("stopping"), "")
	client.Disconnect(250)
}

// cycle is one probe's result, shared by every node command carrying its req_id.
type cycle struct {
	entries []arpEntry
	at      time.Time
}

type node struct {
	client  mqtt.Client
	uid     string
	root    bool
	verbose bool

	// Serialises the ARP work. Probes are seconds apart and each takes at most
	// a second or two, so nothing is lost by doing them one at a time — and it
	// removes the race where two commands of the same fan-out both miss the
	// cache and duplicate the lookup.
	mu        sync.Mutex
	cache     map[uint32]cycle
	seen      map[string]bool // address -> was reachable last time it was asked about
	lastProbe time.Time
}

func (n *node) onCommand(_ mqtt.Client, msg mqtt.Message) {
	// home/<uid>/devices/<device>/probe/cmd
	parts := strings.Split(msg.Topic(), "/")
	if len(parts) < 6 {
		return
	}
	device := parts[3]

	var cmd probeCmd
	if err := json.Unmarshal(msg.Payload(), &cmd); err != nil {
		event(red("bad command"), fmt.Sprintf("from %s: %v", short(device), err))
		return
	}

	// Off the MQTT callback goroutine: the ARP work blocks for up to a second
	// and paho delivers messages in order on a single goroutine.
	go func() {
		switch cmd.Op {
		case "arp":
			n.doArp(device, cmd)
		case "sweep":
			n.doSweep(device, cmd)
		default:
			event(red("unknown op"), cmd.Op)
		}
	}()
}

// onPresence echoes the backend's decision. The topic is retained, so the
// current value arrives on connect.
func (n *node) onPresence(_ mqtt.Client, msg mqtt.Message) {
	state := strings.TrimSpace(string(msg.Payload()))
	switch state {
	case "home":
		banner(green("BACKEND SAYS: HOME"), "the return action has run, if one is configured")
	case "away":
		banner(yellow("BACKEND SAYS: AWAY"), "the leaving action has run, if one is configured")
	default:
		event(dim("presence"), state)
	}
}

func (n *node) doArp(device string, cmd probeCmd) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.lastProbe = time.Now()

	// Same cycle, another node: answer from what was already measured rather
	// than probing again.
	if c, ok := n.cache[cmd.ReqID]; ok && time.Since(c.at) < cycleReuse {
		if n.verbose {
			event(dim("  also"), dim(fmt.Sprintf("answered req %d for %s", cmd.ReqID, short(device))))
		}
		n.reply(device, probeReply{ReqID: cmd.ReqID, Node: device, Entries: c.entries})
		return
	}

	timeout := time.Duration(cmd.TimeoutMS) * time.Millisecond
	if timeout <= 0 {
		timeout = 1500 * time.Millisecond
	}

	n.flush(cmd.IP)
	mac := resolve(cmd.IP, timeout)

	var entries []arpEntry
	if mac != "" {
		entries = append(entries, arpEntry{IP: cmd.IP, MAC: mac})
	}
	n.remember(cmd.ReqID, entries)

	// The routine line first, then a banner if this changed anything. Every
	// probe prints, so a quiet terminal means the backend stopped asking —
	// never that the node is sitting on an answer.
	was, known := n.seen[cmd.IP]
	n.seen[cmd.IP] = mac != ""

	if mac != "" {
		event(green("found"), fmt.Sprintf("%s is %s", cmd.IP, bold(mac)))
	} else {
		event(dim("no answer"), dim(cmd.IP))
	}

	switch transition(known, was, mac != "") {
	case appeared:
		banner(green("DEVICE FOUND"), fmt.Sprintf("%s answered from %s", cmd.IP, mac))
	case vanished:
		banner(red("DEVICE DISCONNECTED"), fmt.Sprintf("%s stopped answering — the backend now starts its countdown", cmd.IP))
	}

	n.reply(device, probeReply{ReqID: cmd.ReqID, Node: device, Entries: entries})
}

func (n *node) doSweep(device string, cmd probeCmd) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.lastProbe = time.Now()

	if c, ok := n.cache[cmd.ReqID]; ok && time.Since(c.at) < cycleReuse {
		n.replyChunked(device, cmd.ReqID, c.entries)
		return
	}

	base := subnetBase()
	if base == "" {
		event(red("sweep"), "no usable IPv4 interface")
		n.reply(device, probeReply{ReqID: cmd.ReqID, Node: device})
		return
	}
	event(cyan("sweep"), fmt.Sprintf("scanning %s%d-%d, this takes a few seconds", base, cmd.First, cmd.Last))

	// One flush of the whole table, rather than 254 individual ones: a sweep is
	// looking for whatever is out there, and the per-address freshness that
	// matters for a targeted probe does not apply.
	if n.root {
		_ = exec.Command("arp", "-a", "-d").Run()
	}

	// Bounded fan-out. Serial would take minutes and outlast the backend's
	// collection window, which is 25 s by default.
	var wg sync.WaitGroup
	gate := make(chan struct{}, 32)
	for i := int(cmd.First); i <= int(cmd.Last); i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			gate <- struct{}{}
			defer func() { <-gate }()
			provoke(fmt.Sprintf("%s%d", base, i), 700*time.Millisecond)
		}(i)
	}
	wg.Wait()

	var entries []arpEntry
	for ip, mac := range table() {
		if inRange(ip, base, cmd.First, cmd.Last) {
			entries = append(entries, arpEntry{IP: ip, MAC: mac})
		}
	}
	// Numerically, not lexically: sorting the text puts .243 above .36, which
	// makes a list you are meant to pick your phone out of hard to read.
	sort.Slice(entries, func(i, j int) bool { return lastOctet(entries[i].IP) < lastOctet(entries[j].IP) })
	n.remember(cmd.ReqID, entries)

	event(cyan("sweep"), fmt.Sprintf("found %d host(s)", len(entries)))
	for _, e := range entries {
		note := ""
		if randomized(e.MAC) {
			note = green("  ← randomized address, likely a phone")
		}
		fmt.Printf("           %-16s %s%s\n", e.IP, dim(e.MAC), note)
	}

	n.replyChunked(device, cmd.ReqID, entries)
}

// change is what one probe did to an address's reachability.
type change int

const (
	unchanged change = iota
	appeared
	vanished
)

// transition decides whether a probe is worth a banner.
//
// `known` is whether this address has ever been probed before, `was` its last
// answer, `found` this one. The first sighting counts as appearing — starting
// up and immediately confirming the phone is there is the reassurance the
// whole terminal exists to give. A first *miss* is not a disappearance: the
// address was never seen, so nothing was lost, and shouting about it would
// train the reader to ignore the banner that matters.
func transition(known, was, found bool) change {
	switch {
	case found && (!known || !was):
		return appeared
	case !found && known && was:
		return vanished
	default:
		return unchanged
	}
}

// remember stores a cycle's result and drops cycles old enough that no node
// could still be asking about them.
func (n *node) remember(reqID uint32, entries []arpEntry) {
	n.cache[reqID] = cycle{entries: entries, at: time.Now()}
	for id, c := range n.cache {
		if time.Since(c.at) > 2*cycleReuse {
			delete(n.cache, id)
		}
	}
}

// replyChunked splits a sweep exactly as the firmware splits it: several
// messages sharing one req_id, no end-of-stream marker, backend accumulates
// until its window closes.
func (n *node) replyChunked(device string, reqID uint32, entries []arpEntry) {
	if len(entries) == 0 {
		n.reply(device, probeReply{ReqID: reqID, Node: device})
		return
	}
	for start := 0; start < len(entries); start += sweepChunk {
		end := min(start+sweepChunk, len(entries))
		n.reply(device, probeReply{ReqID: reqID, Node: device, Entries: entries[start:end]})
	}
}

func (n *node) reply(device string, r probeReply) {
	if r.Entries == nil {
		r.Entries = []arpEntry{}
	}
	payload, err := json.Marshal(r)
	if err != nil {
		event(red("encode failed"), err.Error())
		return
	}
	topic := fmt.Sprintf("home/%s/devices/%s/probe/reply", n.uid, device)
	n.client.Publish(topic, 0, false, payload)
}

// watchForSilence says something when no probe has arrived for a while.
//
// A node that is working perfectly and a node that never connected look
// identical from the terminal — both print nothing. This distinguishes them.
func (n *node) watchForSilence() {
	warned := false
	for range time.Tick(15 * time.Second) {
		n.mu.Lock()
		last := n.lastProbe
		n.mu.Unlock()

		if last.IsZero() {
			continue // nothing has ever arrived; the startup message covers it
		}
		if time.Since(last) > quietWarnAfter {
			if !warned {
				event(yellow("quiet"), fmt.Sprintf("no probe for %s — is the automation still enabled?", time.Since(last).Round(time.Second)))
				warned = true
			}
		} else {
			warned = false
		}
	}
}

// flush drops the cached answer for one address.
//
// This is the single most important line in the whole tool, for the same
// reason it is in the firmware: without it the lookup below returns whatever
// was true the last time anything talked to that address, and a phone that
// left an hour ago still reads as home.
func (n *node) flush(ip string) {
	if !n.root {
		return
	}
	_ = exec.Command("arp", "-d", ip).Run()
}

// provoke sends one ICMP echo purely to make the kernel resolve the address.
//
// The echo reply is irrelevant and usually never comes — a phone with its
// screen off ignores ICMP. The ARP exchange underneath it is the point, and
// the WiFi chipset answers that from its offload engine while the CPU sleeps.
func provoke(ip string, timeout time.Duration) {
	ms := int(timeout.Milliseconds())
	if ms < 100 {
		ms = 100
	}
	_ = exec.Command("ping", "-c", "1", "-W", fmt.Sprint(ms), ip).Run()
}

// resolve provokes an address and reads the answer back, retrying the read
// once before giving up.
//
// `ping` can return before the kernel has installed the entry — it gives up on
// the echo, not on the resolution underneath it — and reading a beat too early
// reports a host that is plainly there as missing. The state machine debounces
// hard enough that one such miss would never move presence, but it would print
// a disconnection that did not happen, and a status display that cries wolf is
// worse than none. The retry is bounded and biased the same way the rest of
// the design is: toward "still here".
func resolve(ip string, timeout time.Duration) string {
	provoke(ip, timeout)
	if mac := lookup(ip); mac != "" {
		return mac
	}
	time.Sleep(250 * time.Millisecond)
	return lookup(ip)
}

// lookup reads one address out of the ARP cache.
func lookup(ip string) string {
	out, err := exec.Command("arp", "-n", ip).Output()
	if err != nil {
		return ""
	}
	m := arpLine.FindStringSubmatch(string(out))
	if m == nil {
		return ""
	}
	return normalizeMAC(m[2])
}

// table reads every resolved entry in the ARP cache.
func table() map[string]string {
	out, err := exec.Command("arp", "-an").Output()
	if err != nil {
		return nil
	}
	found := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		if m := arpLine.FindStringSubmatch(line); m != nil {
			found[m[1]] = normalizeMAC(m[2])
		}
	}
	return found
}

// normalizeMAC zero-pads each octet.
//
// macOS prints `c:4e:a0:68:5f:84`, eleven characters, and the backend's parser
// requires exactly twelve hex digits — so the unpadded form is rejected and
// every probe silently reports nothing found.
func normalizeMAC(s string) string {
	parts := strings.Split(strings.ToLower(s), ":")
	if len(parts) != 6 {
		return ""
	}
	for i, p := range parts {
		if len(p) == 1 {
			parts[i] = "0" + p
		} else if len(p) != 2 {
			return ""
		}
	}
	return strings.Join(parts, ":")
}

// randomized reports the locally-administered bit, which every modern phone
// sets on the per-network address it invents. Infrastructure carries a real
// burned-in vendor OUI and does not.
func randomized(mac string) bool {
	var first uint8
	if _, err := fmt.Sscanf(mac, "%02x", &first); err != nil {
		return false
	}
	return first&0x02 != 0
}

// primaryInterface reports the first non-loopback private IPv4 address, which
// is the same rule the Tauri app's lan_local_ip uses.
func primaryInterface() (string, string) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "?", "?"
	}
	for _, i := range ifaces {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := i.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if ipnet, ok := a.(*net.IPNet); ok {
				if v4 := ipnet.IP.To4(); v4 != nil && v4.IsPrivate() {
					return i.Name, v4.String()
				}
			}
		}
	}
	return "?", "?"
}

// subnetBase returns the local /24 prefix including the trailing dot.
func subnetBase() string {
	_, ip := primaryInterface()
	i := strings.LastIndex(ip, ".")
	if i < 0 {
		return ""
	}
	return ip[:i+1]
}

// lastOctet returns the final component of a dotted address, or -1.
func lastOctet(ip string) int {
	i := strings.LastIndex(ip, ".")
	if i < 0 {
		return -1
	}
	var octet int
	if _, err := fmt.Sscanf(ip[i+1:], "%d", &octet); err != nil {
		return -1
	}
	return octet
}

func inRange(ip, base string, first, last uint8) bool {
	if !strings.HasPrefix(ip, base) {
		return false
	}
	var octet int
	if _, err := fmt.Sscanf(ip[len(base):], "%d", &octet); err != nil {
		return false
	}
	return octet >= int(first) && octet <= int(last)
}

func short(id string) string {
	if len(id) > 8 {
		return id[:8]
	}
	return id
}

// ── Output ────────────────────────────────────────────────────────────────────

// Colour is dropped when stdout is not a terminal, so piping to a file or to
// grep produces something readable rather than escape codes.
var colour = func() bool {
	st, err := os.Stdout.Stat()
	return err == nil && st.Mode()&os.ModeCharDevice != 0
}()

func paint(code, s string) string {
	if !colour || s == "" {
		return s
	}
	return "\033[" + code + "m" + s + "\033[0m"
}

func green(s string) string  { return paint("32", s) }
func red(s string) string    { return paint("1;31", s) }
func yellow(s string) string { return paint("1;33", s) }
func cyan(s string) string   { return paint("36", s) }
func dim(s string) string    { return paint("2", s) }
func bold(s string) string   { return paint("1", s) }

// event prints one timestamped line: the label is padded so the detail column
// lines up and the log can be skimmed vertically.
func event(label, detail string) {
	pad := 11 + len(label) - len([]rune(stripANSI(label)))
	fmt.Printf("%s  %-*s %s\n", dim(time.Now().Format("15:04:05")), pad, label, detail)
}

// banner marks the things worth noticing across a terminal full of routine
// probe lines: reachability changing, and the backend's verdict.
func banner(title, detail string) {
	fmt.Println()
	fmt.Printf("  ══ %s ══\n", title)
	if detail != "" {
		fmt.Printf("     %s\n", dim(detail))
	}
	fmt.Println()
}

var ansi = regexp.MustCompile(`\033\[[0-9;]*m`)

func stripANSI(s string) string { return ansi.ReplaceAllString(s, "") }
