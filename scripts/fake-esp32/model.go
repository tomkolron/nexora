package main

import (
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textinput"
	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

const onlineWindow = 15 * time.Second // matches PONG_TIMEOUT_MS in shared/ui/src/lib/deviceConstants.ts
const maxLogLines = 500

type mode int

const (
	modeCredUser mode = iota
	modeCredSecret
	modeNormal
	modeAddDevice
	modeRemoveDevice
	modeHideDevice
)

type deviceState struct {
	id       string
	name     string // from -discover; empty for hand-added devices
	lastPing time.Time
	seen     bool
	hidden   bool
	style    lipgloss.Style
}

// label is what the device table shows: its name when we know one, since a
// screen full of raw UUIDs tells you nothing about which board is which.
func (d *deviceState) label() string {
	if d.name == "" {
		return d.id
	}
	return fmt.Sprintf("%s  %s", d.name, dimStyle.Render(shortID(d.id)))
}

func shortID(id string) string {
	if len(id) <= 8 {
		return id
	}
	return id[:8]
}

type tickMsg time.Time

type model struct {
	userID     string
	mqttSecret string
	mqtt       *mqttClient
	events     chan tea.Msg

	// deviceIDs from a loaded config, re-subscribed once the broker connects.
	pendingDeviceIDs []string
	deviceNames      map[string]string

	devices map[string]*deviceState
	order   []string

	logs     []string
	viewport viewport.Model
	ready    bool

	input textinput.Model
	mode  mode

	connected bool
	lastErr   error

	width, height int
}

func initialModel(cfg config) model {
	events := make(chan tea.Msg, 256)

	ti := textinput.New()
	ti.CharLimit = 128

	m := model{
		userID:           cfg.UserID,
		mqttSecret:       cfg.MqttSecret,
		events:           events,
		pendingDeviceIDs: cfg.DeviceIDs,
		deviceNames:      cfg.DeviceNames,
		devices:          make(map[string]*deviceState),
		input:            ti,
	}

	if cfg.UserID != "" && cfg.MqttSecret != "" {
		m.mqtt = newMQTTClient(cfg.UserID, cfg.MqttSecret, events)
		m.mode = modeAddDevice // becomes modeNormal automatically if pendingDeviceIDs restores any
	} else {
		m.mode = modeCredUser
	}
	m.setPromptForMode()
	return m
}

// setPromptForMode configures the shared text input's prompt/placeholder/echo
// for whichever mode is currently active.
func (m *model) setPromptForMode() {
	m.input.SetValue("")
	switch m.mode {
	case modeCredUser:
		m.input.Prompt = "nexora user id> "
		m.input.Placeholder = "from GET /users/me"
		m.input.EchoMode = textinput.EchoNormal
	case modeCredSecret:
		m.input.Prompt = "mqtt secret> "
		m.input.Placeholder = "from GET /users/me"
		m.input.EchoMode = textinput.EchoPassword
		m.input.EchoCharacter = '•'
	case modeAddDevice:
		m.input.Prompt = "add device id> "
		m.input.Placeholder = "device id"
		m.input.EchoMode = textinput.EchoNormal
	case modeRemoveDevice:
		m.input.Prompt = "remove device id> "
		m.input.Placeholder = "device id"
		m.input.EchoMode = textinput.EchoNormal
	case modeHideDevice:
		m.input.Prompt = "hide/unhide device id> "
		m.input.Placeholder = "device id"
		m.input.EchoMode = textinput.EchoNormal
	}
	m.input.Focus()
}

func waitForMsg(events chan tea.Msg) tea.Cmd {
	return func() tea.Msg {
		return <-events
	}
}

func tickCmd() tea.Cmd {
	return tea.Tick(time.Second, func(t time.Time) tea.Msg { return tickMsg(t) })
}

func connectCmd(m *mqttClient) tea.Cmd {
	return func() tea.Msg {
		if err := m.connect(); err != nil {
			return mqttDisconnected{err: err}
		}
		return nil
	}
}

func (m model) Init() tea.Cmd {
	cmds := []tea.Cmd{waitForMsg(m.events), tickCmd(), textinput.Blink}
	if m.mqtt != nil {
		cmds = append(cmds, connectCmd(m.mqtt))
	}
	return tea.Batch(cmds...)
}

func (m *model) persist() {
	_ = saveConfig(config{
		UserID:      m.userID,
		MqttSecret:  m.mqttSecret,
		DeviceIDs:   m.order,
		DeviceNames: m.deviceNames,
	})
}

func (m *model) addDevice(id string) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	if _, exists := m.devices[id]; exists {
		m.appendLog(id, fmt.Sprintf("device %s already added", id))
		return
	}
	d := &deviceState{id: id, name: m.deviceNames[id], style: deviceColorStyle(len(m.order))}
	m.devices[id] = d
	m.order = append(m.order, id)
	if err := m.mqtt.subscribeDevice(id); err != nil {
		m.appendLog(id, fmt.Sprintf("subscribe failed for %s: %v", id, err))
		return
	}
	if d.name != "" {
		m.appendLog(id, fmt.Sprintf("watching %s (%s)", d.name, id))
	} else {
		m.appendLog(id, fmt.Sprintf("watching device %s", id))
	}
	m.persist()
}

func (m *model) removeDevice(id string) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	if _, exists := m.devices[id]; !exists {
		m.appendLog("", fmt.Sprintf("no such device: %s", id))
		return
	}
	if err := m.mqtt.unsubscribeDevice(id); err != nil {
		m.appendLog("", fmt.Sprintf("unsubscribe failed for %s: %v", id, err))
	}
	delete(m.devices, id)
	for i, existing := range m.order {
		if existing == id {
			m.order = append(m.order[:i], m.order[i+1:]...)
			break
		}
	}
	m.appendLog("", fmt.Sprintf("removed device %s", id))
	m.persist()
}

func (m *model) toggleHideDevice(id string) {
	id = strings.TrimSpace(id)
	d, exists := m.devices[id]
	if !exists {
		m.appendLog("", fmt.Sprintf("no such device: %s", id))
		return
	}
	d.hidden = !d.hidden
	if d.hidden {
		m.appendLog("", fmt.Sprintf("muted logs for %s", id))
	} else {
		m.appendLog("", fmt.Sprintf("unmuted logs for %s", id))
	}
}

// recalcLayout resizes the log viewport to fill whatever space is left after
// the header, device table (which grows as devices are added), and footer.
// Must be called both on terminal resize and whenever the device count changes.
func (m *model) recalcLayout() {
	if !m.ready {
		return
	}
	headerH := 1
	tableH := len(m.order) + 2
	if tableH < 3 {
		tableH = 3
	}
	footerH := 1
	logBoxBorderH := 2 // logBox is rendered through boxStyle, which adds its own border
	vpHeight := m.height - headerH - tableH - footerH - logBoxBorderH
	if vpHeight < 3 {
		vpHeight = 3
	}
	m.viewport.Width = m.width - 2
	m.viewport.Height = vpHeight
}

// appendLog renders line in its device's color (deviceID "" for system
// messages not tied to any one device, e.g. broker connect/disconnect, or
// device add/remove/mute lifecycle messages).
func (m *model) appendLog(deviceID, line string) {
	ts := dimStyle.Render(time.Now().Format("15:04:05"))
	rendered := line
	if d, ok := m.devices[deviceID]; ok {
		rendered = d.style.Render(line)
	}
	m.logs = append(m.logs, fmt.Sprintf("[%s] %s", ts, rendered))
	if len(m.logs) > maxLogLines {
		m.logs = m.logs[len(m.logs)-maxLogLines:]
	}
	if m.ready {
		m.viewport.SetContent(strings.Join(m.logs, "\n"))
		m.viewport.GotoBottom()
	}
}

// handleIncoming mirrors the old fake-esp32.js behavior: silently ack pings,
// ignore our own pong echoes, log everything else (unless the device is
// muted), and echo <suffix>_cmd back as <suffix> so the app's UI updates as
// if a real device confirmed the command.
func (m *model) handleIncoming(topic, payload string) {
	parts := strings.Split(topic, "/")
	if len(parts) < 5 {
		m.appendLog("", fmt.Sprintf("%s = %s", topic, payload))
		return
	}
	deviceID := parts[3]
	suffix := strings.Join(parts[4:], "/")

	if suffix == "ping" {
		if d, ok := m.devices[deviceID]; ok {
			d.lastPing = time.Now()
			d.seen = true
		}
		m.mqtt.publish(m.mqtt.deviceTopic(deviceID, "pong"), "1")
		return
	}
	if suffix == "pong" {
		return
	}

	if d, ok := m.devices[deviceID]; ok && d.hidden {
		return
	}

	m.appendLog(deviceID, fmt.Sprintf("%s = %s", topic, payload))

	echoes, err := commandEchoes(topic, payload)
	if err != nil {
		m.appendLog(deviceID, fmt.Sprintf("-> %v", err))
		return
	}
	for _, e := range echoes {
		m.mqtt.publish(e.topic, e.payload)
		m.appendLog(deviceID, fmt.Sprintf("-> echoed %s = %s", e.topic, e.payload))
	}
}

func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {

	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		if !m.ready {
			m.viewport = viewport.New(m.width, 3)
			m.viewport.SetContent(strings.Join(m.logs, "\n"))
			m.viewport.GotoBottom()
			m.ready = true
		}
		m.recalcLayout()
		return m, nil

	case tickMsg:
		return m, tickCmd()

	case mqttConnected:
		m.connected = true
		m.lastErr = nil
		m.appendLog("", "connected to broker")
		for _, id := range m.pendingDeviceIDs {
			m.addDevice(id)
		}
		m.pendingDeviceIDs = nil
		m.recalcLayout()
		if m.mode == modeAddDevice && len(m.order) > 0 {
			m.mode = modeNormal
			m.input.Blur()
		}
		return m, waitForMsg(m.events)

	case mqttDisconnected:
		m.connected = false
		m.lastErr = msg.err
		if msg.err != nil {
			m.appendLog("", fmt.Sprintf("disconnected: %v", msg.err))
		}
		return m, waitForMsg(m.events)

	case mqttMsg:
		m.handleIncoming(msg.topic, msg.payload)
		return m, waitForMsg(m.events)

	case tea.KeyMsg:
		if m.mode != modeNormal {
			switch msg.Type {
			case tea.KeyCtrlC:
				return m, tea.Quit
			case tea.KeyEnter:
				return m.submitPrompt()
			case tea.KeyEsc:
				// Credential entry is mandatory on first run; there's nothing
				// to fall back to yet, so Esc only cancels the optional prompts.
				if m.mode != modeCredUser && m.mode != modeCredSecret && len(m.order) > 0 {
					m.mode = modeNormal
					m.input.Blur()
				}
				return m, nil
			}
			var cmd tea.Cmd
			m.input, cmd = m.input.Update(msg)
			return m, cmd
		}

		switch msg.String() {
		case "q", "ctrl+c":
			return m, tea.Quit
		case "a":
			m.mode = modeAddDevice
			m.setPromptForMode()
			return m, textinput.Blink
		case "r":
			m.mode = modeRemoveDevice
			m.setPromptForMode()
			return m, textinput.Blink
		case "h":
			m.mode = modeHideDevice
			m.setPromptForMode()
			return m, textinput.Blink
		}
		var cmd tea.Cmd
		m.viewport, cmd = m.viewport.Update(msg)
		return m, cmd
	}

	return m, nil
}

// submitPrompt handles Enter for whichever non-normal mode is active.
func (m model) submitPrompt() (tea.Model, tea.Cmd) {
	value := m.input.Value()
	switch m.mode {
	case modeCredUser:
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return m, nil
		}
		m.userID = trimmed
		m.mode = modeCredSecret
		m.setPromptForMode()
		return m, nil

	case modeCredSecret:
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return m, nil
		}
		m.mqttSecret = trimmed
		m.mqtt = newMQTTClient(m.userID, m.mqttSecret, m.events)
		m.persist()
		m.mode = modeAddDevice
		m.setPromptForMode()
		return m, connectCmd(m.mqtt)

	case modeAddDevice:
		m.addDevice(value)
		m.recalcLayout()
		if len(m.order) > 0 {
			m.mode = modeNormal
			m.input.Blur()
		} else {
			m.setPromptForMode()
		}
		return m, nil

	case modeRemoveDevice:
		m.removeDevice(value)
		m.recalcLayout()
		m.mode = modeNormal
		m.input.Blur()
		return m, nil

	case modeHideDevice:
		m.toggleHideDevice(value)
		m.mode = modeNormal
		m.input.Blur()
		return m, nil
	}

	return m, nil
}

var (
	headerStyle = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("212"))
	dimStyle    = lipgloss.NewStyle().Foreground(lipgloss.Color("240"))
	onlineDot   = lipgloss.NewStyle().Foreground(lipgloss.Color("42")).Render("●")
	offlineDot  = lipgloss.NewStyle().Foreground(lipgloss.Color("196")).Render("●")
	pendingDot  = lipgloss.NewStyle().Foreground(lipgloss.Color("240")).Render("○")
	boxStyle    = lipgloss.NewStyle().Border(lipgloss.NormalBorder()).Padding(0, 1)
)

func (m model) View() string {
	if !m.ready {
		return "starting up...\n"
	}

	status := "disconnected"
	if m.connected {
		status = "connected"
	}
	userLabel := m.userID
	if userLabel == "" {
		userLabel = "(not set)"
	}
	header := headerStyle.Render("fake-esp32-tui") + dimStyle.Render(fmt.Sprintf("  user=%s  broker=%s  [%s]", userLabel, brokerURL, status))

	var rows []string
	if len(m.order) == 0 {
		rows = append(rows, dimStyle.Render("no devices yet — add one below"))
	}
	for _, id := range m.order {
		d := m.devices[id]
		dot := pendingDot
		last := "waiting for first ping..."
		if d.seen {
			if time.Since(d.lastPing) < onlineWindow {
				dot = onlineDot
			} else {
				dot = offlineDot
			}
			last = fmt.Sprintf("last ping %s ago", time.Since(d.lastPing).Round(time.Second))
		}
		suffix := dimStyle.Render(last)
		if d.hidden {
			suffix = dimStyle.Render(last + "  (muted)")
		}
		rows = append(rows, fmt.Sprintf("%s %s  %s", dot, d.style.Render(d.label()), suffix))
	}
	table := boxStyle.Width(m.width - 2).Render(strings.Join(rows, "\n"))

	logBox := boxStyle.Width(m.width - 2).Render(m.viewport.View())

	var footer string
	switch m.mode {
	case modeCredUser, modeCredSecret:
		footer = m.input.View() + dimStyle.Render("  (enter to confirm)")
	case modeAddDevice, modeRemoveDevice, modeHideDevice:
		footer = m.input.View() + dimStyle.Render("  (enter: confirm, esc: cancel)")
	default:
		footer = dimStyle.Render("a: add   r: remove   h: hide/unhide   q: quit   ↑/↓ pgup/pgdn: scroll log")
	}

	return lipgloss.JoinVertical(lipgloss.Left, header, table, logBox, footer)
}
