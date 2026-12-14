/*
  Vibey cap: Bluetooth test program for an ESP32 board.

  What it does
    - Shows up over Bluetooth Low Energy as "Vibey".
    - Receives the app's messages (see docs/BLUETOOTH.md) and switches motor pins on and off.
    - Blinks the board's own light for every pulse, so it can be tried with no motors wired at all.
    - Prints everything to the Serial Monitor at 115200 baud.

  Before uploading
    1. Arduino IDE > Boards Manager > install "esp32" by Espressif Systems.
    2. Tools > Board: pick your exact board. Tools > Port: pick the board's port.
    3. Set the motor pins below. Leave a pin as -1 if nothing is wired to it yet.

  Note: the board must have Bluetooth. ESP32, ESP32-S3 and ESP32-C3 do. ESP32-S2 boards do NOT.
  Wiring: drive each vibration motor through a transistor or a motor driver, never straight from a pin.
*/

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

// ---- Settings you may change -------------------------------------------------
// Motor pins, from the wearer's left to right: left, front-left, front, front-right, right.
const int MOTOR_PINS[5] = { -1, -1, -1, -1, -1 };
// EXAMPLE for an Adafruit ESP32-S3 Feather. These numbers are made up to show the format.
// Replace them with the pins your motors are really soldered to, then delete the line above:
//   const int MOTOR_PINS[5] = { 9, 10, 11, 12, 14 };
// Until real pins are set, every pulse blinks the board's light only, which is safe on a fully wired cap.
const int MOTOR_ON = HIGH;          // set to LOW if your driver switches on with a low signal

#ifdef LED_BUILTIN
const int LED_PIN = LED_BUILTIN;    // blinks with every pulse
#else
const int LED_PIN = -1;             // no built-in light known for this board: set a pin here if you add an LED
#endif
// ------------------------------------------------------------------------------

#define SERVICE_UUID "7b1e0001-5a3c-4f0e-9d2b-56494245590a"
#define COMMAND_UUID "7b1e0002-5a3c-4f0e-9d2b-56494245590a"   // app -> cap
#define STATUS_UUID  "7b1e0003-5a3c-4f0e-9d2b-56494245590a"   // cap -> app

enum { M_L = 1, M_FL = 2, M_F = 4, M_FR = 8, M_R = 16 };

BLECharacteristic *statusChar = nullptr;
bool connected = false;
bool greet = false;                 // the app said hello: answer from loop(), not from the Bluetooth callback
String pending = "";                // message being received
String inbox[8];                    // complete messages waiting for loop()
volatile uint8_t inHead = 0, inTail = 0;

// The pulse being played
uint8_t pulseMask = 0;
int pulsesLeft = 0;
unsigned long pulseMs = 0, phaseEnds = 0;
bool pulseOn = false;
unsigned long lastBattery = 0;

void setMotors(uint8_t mask, bool on) {
  for (int i = 0; i < 5; i++) {
    if (MOTOR_PINS[i] < 0) continue;
    bool thisOne = on && (mask & (1 << i));
    digitalWrite(MOTOR_PINS[i], thisOne ? MOTOR_ON : !MOTOR_ON);
  }
  if (LED_PIN >= 0) digitalWrite(LED_PIN, (on && mask) ? HIGH : LOW);
}

void stopPulse() {
  pulsesLeft = 0; pulseOn = false; pulseMask = 0;
  setMotors(0, false);
}

uint8_t maskFor(const String &dir) {
  if (dir == "L")   return M_L;
  if (dir == "FL")  return M_FL;
  if (dir == "F")   return M_F;
  if (dir == "FR")  return M_FR;
  if (dir == "R")   return M_R;
  if (dir == "B")   return M_L | M_R;      // five motors across the front: "behind" is both ends
  if (dir == "BL")  return M_L;
  if (dir == "BR")  return M_R;
  if (dir == "ALL") return M_L | M_FL | M_F | M_FR | M_R;
  return 0;
}

void sendStatus(const String &line) {
  Serial.println("  cap -> app: " + line);
  if (!connected || !statusChar) return;
  String out = line + "\n";
  statusChar->setValue((uint8_t *)out.c_str(), out.length());
  statusChar->notify();
}

// Split "P,L,2,200,60" into its parts
String part(const String &msg, int n) {
  int start = 0;
  for (int i = 0; i < n; i++) {
    start = msg.indexOf(',', start);
    if (start < 0) return "";
    start++;
  }
  int end = msg.indexOf(',', start);
  return end < 0 ? msg.substring(start) : msg.substring(start, end);
}

void handle(const String &msg) {
  Serial.println("app -> cap: " + msg);
  char kind = msg.length() ? msg.charAt(0) : ' ';
  if (kind == 'H') {                       // hello
    greet = true;
  } else if (kind == 'P') {                // P,<direction>,<count>,<ms>,<strength>
    uint8_t mask = maskFor(part(msg, 1));
    int count = part(msg, 2).toInt();
    int ms = part(msg, 3).toInt();
    if (!mask) { sendStatus("E,2"); return; }          // unknown direction
    if (count < 1) count = 1;
    if (count > 10) count = 10;
    if (ms < 20) ms = 20;
    if (ms > 3000) ms = 3000;                           // safety: no motor stays on longer than 3 seconds
    pulseMask = mask; pulsesLeft = count; pulseMs = ms;
    pulseOn = true; phaseEnds = millis() + pulseMs;
    setMotors(pulseMask, true);
  } else if (kind == 'X') {                // stop everything now
    stopPulse();
  } else if (kind == 'S' || kind == 'G' || kind == 'N') {
    // strength, obstacle range, night mode: accepted, not used by this test program
  } else {
    sendStatus("E,1");                     // unknown message
  }
}

class ServerEvents : public BLEServerCallbacks {
  void onConnect(BLEServer *server) override {
    connected = true;
    Serial.println("Phone connected");
  }
  void onDisconnect(BLEServer *server) override {
    connected = false;
    stopPulse();                           // safety: never keep buzzing with no phone
    Serial.println("Phone disconnected. Advertising again.");
    BLEDevice::startAdvertising();         // so the app can reconnect by itself
  }
};

class CommandEvents : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    auto value = c->getValue();
    for (size_t i = 0; i < value.length(); i++) {
      char ch = (char)value[i];
      if (ch == '\n' || ch == '\r') {
        if (pending.length()) {
          uint8_t next = (inHead + 1) % 8;
          if (next != inTail) { inbox[inHead] = pending; inHead = next; }   // full inbox: drop the newest
          pending = "";
        }
      } else if (pending.length() < 40) {
        pending += ch;
      }
    }
  }
};

void setup() {
  Serial.begin(115200);
  for (int i = 0; i < 5; i++) {
    if (MOTOR_PINS[i] >= 0) { pinMode(MOTOR_PINS[i], OUTPUT); digitalWrite(MOTOR_PINS[i], !MOTOR_ON); }
  }
  if (LED_PIN >= 0) { pinMode(LED_PIN, OUTPUT); digitalWrite(LED_PIN, LOW); }

  BLEDevice::init("Vibey");
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerEvents());
  BLEService *service = server->createService(SERVICE_UUID);

  BLECharacteristic *command = service->createCharacteristic(
    COMMAND_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  command->setCallbacks(new CommandEvents());

  statusChar = service->createCharacteristic(STATUS_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  statusChar->addDescriptor(new BLE2902());

  service->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.println("Vibey cap test is running. In the app: Connect, then \"Look for my cap\".");
}

void loop() {
  while (inTail != inHead) {
    String msg = inbox[inTail];
    inTail = (inTail + 1) % 8;
    handle(msg);
  }
  if (greet) {
    greet = false;
    delay(150);                            // give the phone a moment to start listening for status
    sendStatus("V,1,5");                   // protocol version 1, five motors
    sendStatus("B,100");                   // battery: fixed at 100 until a battery gauge is wired
    lastBattery = millis();
  }

  // Play the current pulse without blocking, so a Stop is obeyed at once
  if (pulsesLeft > 0 && (long)(millis() - phaseEnds) >= 0) {
    if (pulseOn) {
      setMotors(pulseMask, false);
      pulseOn = false;
      pulsesLeft--;
      phaseEnds = millis() + pulseMs;      // gap as long as the pulse
    } else {
      setMotors(pulseMask, true);
      pulseOn = true;
      phaseEnds = millis() + pulseMs;
    }
  }

  if (connected && millis() - lastBattery > 60000UL) {
    lastBattery = millis();
    sendStatus("B,100");
  }
  delay(2);
}
