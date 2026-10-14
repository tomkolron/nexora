// Beer coaster chug timer - ESP32-C3 SuperMini
//
// A button under the coaster is held down by the weight of the cup.
//   cup put down  -> button pressed  -> armed, ready to go
//   cup lifted    -> button released -> timer starts
//   cup put down  -> button pressed  -> timer stops, time is pushed to ntfy.sh
//
// Wiring: button between GPIO4 and GND (internal pull-up, so pressed == LOW).
// Read the result with:  curl -s https://ntfy.sh/<your-topic>/json

#include <WiFi.h>
#include <HTTPClient.h>

// ---------------------------------------------------------------- config ---
const char *WIFI_SSID = "HOTWiFi-436F";
const char *WIFI_PASS = "10203040";

// Pick your own random-ish topic name - anyone who knows it can read it.
const char *NTFY_URL = "https://ntfy.sh/beer-coaster-7f3a2";

const int BUTTON_PIN = 3;  // to GND
const int LED_PIN    = 8;  // onboard LED on the C3 SuperMini (active LOW)

const unsigned long DEBOUNCE_MS  = 40;    // mechanical bounce filter
const unsigned long MIN_CHUG_MS  = 500;   // shorter than this = accidental bump
const unsigned long ARM_DELAY_MS = 3000;  // cup must rest this long before arming

// ----------------------------------------------------------------- state ---
enum State { WAITING, ARMED, RUNNING };
State state = WAITING;

bool          cupIsDown      = false;  // debounced button state
bool          lastRawDown    = false;
unsigned long lastChangeMs   = 0;
unsigned long cupDownSinceMs = 0;
unsigned long chugStartMs    = 0;

void setLed(bool on) { digitalWrite(LED_PIN, on ? LOW : HIGH); }

void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;

  Serial.printf("connecting to %s", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? " ok" : " failed");
  if (WiFi.status() == WL_CONNECTED) Serial.println(WiFi.localIP());
}

void notifyTime(unsigned long ms) {
  connectWifi();
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("no wifi, notification dropped");
    return;
  }

  char body[64];
  snprintf(body, sizeof(body), "Chugged in %lu.%02lu s", ms / 1000, (ms % 1000) / 10);

  HTTPClient http;
  http.begin(NTFY_URL);
  http.addHeader("Title", "Beer coaster");
  http.addHeader("Tags", "beer,stopwatch");
  int code = http.POST((uint8_t *)body, strlen(body));
  Serial.printf("ntfy -> %d (%s)\n", code, body);
  http.end();
}

// Debounced "is the cup sitting on the coaster?" reading.
void readButton() {
  bool raw = (digitalRead(BUTTON_PIN) == LOW);

  if (raw != lastRawDown) {
    lastRawDown  = raw;
    lastChangeMs = millis();
    return;
  }
  if (raw != cupIsDown && millis() - lastChangeMs >= DEBOUNCE_MS) {
    cupIsDown = raw;
    if (cupIsDown) cupDownSinceMs = millis();
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);
  setLed(false);

  connectWifi();
  Serial.println("put the cup down to arm");
}

void loop() {
  bool wasDown = cupIsDown;
  readButton();
  bool changed = (cupIsDown != wasDown);

  switch (state) {
    // Cup has to sit still for a few seconds before the next chug counts, so
    // that lifting it to refill doesn't start the clock.
    case WAITING:
      if (!cupIsDown) {
        setLed(false);
        break;
      }
      setLed((millis() / 500) % 2 == 0);  // slow blink = settling
      if (millis() - cupDownSinceMs >= ARM_DELAY_MS) {
        state = ARMED;
        setLed(true);
        Serial.println("armed - lift to start");
      }
      break;

    case ARMED:
      if (changed && !cupIsDown) {
        chugStartMs = millis();
        state = RUNNING;
        Serial.println("go!");
      }
      break;

    case RUNNING: {
      // blink while the clock is running
      setLed((millis() / 150) % 2 == 0);

      if (changed && cupIsDown) {
        unsigned long elapsed = millis() - chugStartMs;

        if (elapsed < MIN_CHUG_MS) {
          // just a bump, stay armed
          state = ARMED;
          setLed(true);
          Serial.println("too short, ignored");
        } else {
          state = WAITING;
          Serial.printf("%lu ms\n", elapsed);
          notifyTime(elapsed);
          cupDownSinceMs = millis();  // sending took a while, restart the settle
          Serial.println("waiting - leave the cup down to re-arm");
        }
      }
      break;
    }
  }

  delay(5);
}
