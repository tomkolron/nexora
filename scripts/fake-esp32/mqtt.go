package main

import (
	"fmt"
	"math/rand"
	"os"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	mqtt "github.com/eclipse/paho.mqtt.golang"
)

// brokerURL is the dev stack's broker unless NEXORA_FAKE_BROKER overrides it.
func brokerURL() string {
	if u := os.Getenv("NEXORA_FAKE_BROKER"); u != "" {
		return u
	}
	return "tcp://localhost:1883"
}

// mqttMsg is delivered to the bubbletea event loop for every message received
// on any subscribed device topic (see waitForMsg in model.go).
type mqttMsg struct {
	topic   string
	payload string
}

type mqttConnected struct{}

type mqttDisconnected struct{ err error }

// mqttClient wraps the paho client and funnels every callback into a single
// channel so bubbletea's Update loop is the only place that touches model state.
type mqttClient struct {
	client mqtt.Client
	userID string
	events chan tea.Msg
}

func newMQTTClient(userID, secret string, events chan tea.Msg) *mqttClient {
	m := &mqttClient{userID: userID, events: events}

	opts := mqtt.NewClientOptions()
	opts.AddBroker(brokerURL())
	opts.SetClientID(fmt.Sprintf("fake-esp32-tui-%06x", rand.Intn(0xFFFFFF)))
	opts.SetUsername(userID)
	opts.SetPassword(secret)
	opts.SetAutoReconnect(true)
	opts.SetConnectTimeout(5 * time.Second)
	opts.SetOnConnectHandler(func(mqtt.Client) {
		events <- mqttConnected{}
	})
	opts.SetConnectionLostHandler(func(_ mqtt.Client, err error) {
		events <- mqttDisconnected{err: err}
	})

	m.client = mqtt.NewClient(opts)
	return m
}

func (m *mqttClient) connect() error {
	token := m.client.Connect()
	token.Wait()
	return token.Error()
}

// subscribeDevice subscribes to every topic under a device and forwards each
// message to the shared events channel as an mqttMsg.
func (m *mqttClient) subscribeDevice(deviceID string) error {
	filter := fmt.Sprintf("home/%s/devices/%s/#", m.userID, deviceID)
	token := m.client.Subscribe(filter, 0, func(_ mqtt.Client, msg mqtt.Message) {
		m.events <- mqttMsg{topic: msg.Topic(), payload: string(msg.Payload())}
	})
	token.Wait()
	return token.Error()
}

func (m *mqttClient) unsubscribeDevice(deviceID string) error {
	filter := fmt.Sprintf("home/%s/devices/%s/#", m.userID, deviceID)
	token := m.client.Unsubscribe(filter)
	token.Wait()
	return token.Error()
}

func (m *mqttClient) publish(topic, payload string) {
	m.client.Publish(topic, 0, false, payload)
}

func (m *mqttClient) deviceTopic(deviceID, suffix string) string {
	return fmt.Sprintf("home/%s/devices/%s/%s", m.userID, deviceID, suffix)
}
