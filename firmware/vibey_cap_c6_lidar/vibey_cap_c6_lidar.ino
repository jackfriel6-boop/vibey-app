/*
  Vibey hat program WITH LIDAR TEST (ESP32-C6): everything the hat program did (the app drives the
  motors over Bluetooth, the buzz-test commands work over the USB cable), plus it finds the lidar
  sensors and prints their distances, so a bad solder joint shows up straight away.

  LIDAR WIRING (VL53L1X boards, for example CJMCU-531)
    All sensors share four wires:  VIN -> 3V3,  GND -> GND,  SDA -> GPIO6,  SCL -> GPIO7.
    Each sensor ALSO needs its own XSHUT wire back to the board. That wire is how the board tells
    the sensors apart (they all start with the same address):
      left = GPIO18    front-left = GPIO19    front-right = GPIO20    right = GPIO21
    The FRONT sensor is the 8x8 type (VL53L5CX, green board). It has no yellow wire: its LPn pad is tied
    to 3.3 V, so it is always on. The program finds it, moves it out of the way and reports it, but does
    not read it yet. (GPIO22 is kept for a front VL53L1X with an XSHUT wire, in case one is fitted instead.)
    Needs the library "VL53L1X" by Pololu (Arduino IDE > Library Manager).

    lidar       look for the sensors again and say what was found
    watch       print the distances four times a second (type anything to stop)
    scan        list every address that answers on the sensor wires

  Board: ESP32-C6 Dev Module (ESP32-C6-DevKitC-1 style).
  Arduino IDE: Tools > Board > esp32 > "ESP32C6 Dev Module". Needs "esp32 by Espressif Systems" version 3 or newer.
  Tools > USB CDC On Boot: Enabled to use the port marked USB, or use the port marked UART with it Disabled.
  Motors: GPIO 10, 11, 2, 3, 0. Motor rail = 3.9 V LiPo (via the dead Feather BAT/GND), signals from this board.
  Strength is hard-capped at MAX_LEVEL below (about 70%), for the app as well as for the test commands.

    Motor 1 = GPIO10   Motor 2 = GPIO11   Motor 3 = GPIO2   Motor 4 = GPIO3   Motor 5 = GPIO0

  BLUETOOTH (the Vibey app)
    The hat shows up as "Vibey". In the app: Connect my cap, then choose Vibey from the list.
    The app sends short text messages (docs/BLUETOOTH.md in the app's repository):
      H                      hello: the hat answers V,1,5
      P,<dir>,<count>,<ms>,<strength>   pulse. dir = L FL F FR R B BL BR ALL, strength 0..100
      X                      stop now
      S,<0..100>  G,<cm>  N,<0|1>       strength, obstacle range, guiding on/off (stored, G and N not used yet)
    Motors stop by themselves if the phone disconnects, and no pulse is ever longer than 3 seconds.

  WHICH MOTOR IS WHERE
    The app thinks in positions on the head: left, front-left, front, front-right, right.
    Type   test   to feel M1..M5 in turn, then tell the hat the order from the wearer's LEFT to RIGHT:
      order 1 2 3 4 5        (example: order 3 1 2 5 4  means M3 is on the left ... M4 is on the right)
    The hat remembers this when switched off. Type   find   to check: it buzzes left, front-left, front,
    front-right, right in turn and prints each name.

  Serial Monitor: 115200 baud, line ending "Newline". Type a command, press Enter.
  Typing anything while a run is going stops it. A message from the app also stops a test run.

    m 1 | m 3 | m 2 4 | m 135 | m all   choose which motor(s) the other commands act on
    b N [MS]    N buzzes on the chosen motor(s), and use MS as the length if given   e.g.  b 5 20
    go          repeat: N buzzes of the current length
    s N         strength 1..7 for the chosen motor(s) (7 = about 70%, the cap for a 3.9 V LiPo)
    len MS      buzz length in ms, decimals allowed (0.05 .. 5000)
    n N         number of buzzes (1 .. 10000)
    gap MS      pause between buzzes in ms (0 .. 10000)
    alt N [MS]  N rounds, the chosen motors one after the other (1, 2, 3 ... in order)
    sweep       length steps down from 200 ms to 1 ms, 3 buzzes per step (chosen motors)
    1 2 3 4 5   (just press the digit) that motor buzzes: 3 x 100 ms with 150 ms gaps (change with n, len, gap)
    test        walk through the motors: M1, M2, M3, M4, M5 one at a time, then all five together
    order A B C D E   which motor number sits at left, front-left, front, front-right, right
    find        buzz the five head positions from left to right, to check the order
    on          hold the chosen motor(s) on at their strength (auto-off after 30 s), for meter probing
    off         switch everything off
    status      show the settings       help   show this list
*/

#include <Arduino.h>
#include <Preferences.h>
#include <Wire.h>
#include <VL53L1X.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
// Older Bluetooth stacks need the "notifications" descriptor added by hand; the ESP32-C6 one adds it itself.
#if defined(CONFIG_BLUEDROID_ENABLED) && !defined(CONFIG_NIMBLE_ENABLED)
#include <BLE2902.h>
#define VIBEY_ADD_2902 1
#endif

const uint8_t NUM = 5;
const uint8_t MOTOR_PIN[NUM] = {10, 11, 2, 3, 0};

const uint32_t PWM_FREQ = 20000;        // above hearing
const uint8_t  PWM_BITS = 8;            // duty 0..255
const uint32_t ON_TIMEOUT_MS = 30000;   // "on" switches itself off after this

const uint8_t MAX_LEVEL = 7;   // motors are 3 V parts; on a 3.9 V LiPo, 7 = about 70% duty = about 2.7 V average.
uint8_t  level[NUM] = {MAX_LEVEL, MAX_LEVEL, MAX_LEVEL, MAX_LEVEL, MAX_LEVEL};   // strength 1..MAX_LEVEL per motor
uint8_t  selMask = 0x01;                // chosen motors, bit 0 = motor 1 ... bit 4 = motor 5 (starts on motor 1)
float    lenMs = 100.0f;                 // buzz length
float    gapMs = 150.0f;                // pause between buzzes
uint16_t count = 3;                     // buzzes per run
bool     held = false;                  // true while "on" is holding motors
uint32_t heldAt = 0;
String   line;

// ---- Bluetooth link to the app ----
#define SERVICE_UUID "7b1e0001-5a3c-4f0e-9d2b-56494245590a"
#define COMMAND_UUID "7b1e0002-5a3c-4f0e-9d2b-56494245590a"   // app -> hat
#define STATUS_UUID  "7b1e0003-5a3c-4f0e-9d2b-56494245590a"   // hat -> app
const uint8_t  APP_MIN_PERCENT = 30;    // weakest app pulse, as % duty: below this the motors may not spin up
const uint32_t APP_MAX_PULSE_MS = 3000; // safety: no app pulse keeps a motor on longer than this

Preferences prefs;
// Which motor number (1..5) sits at each place on the head, from the wearer's left to right:
// left, front-left, front, front-right, right. Change it with the "order" command; it is remembered.
uint8_t order[NUM] = {1, 2, 3, 4, 5};
const char* const PLACE[NUM] = {"left", "front-left", "front", "front-right", "right"};

BLECharacteristic* statusChar = nullptr;
volatile bool phoneOn = false;          // a phone is connected
volatile bool phoneLeft = false;        // it has just disconnected: loop() tidies up
bool   greet = false;                   // the app said hello: answer from loop()
String pending = "";                    // app message being received
String inbox[8];                        // complete app messages waiting for loop()
volatile uint8_t inHead = 0, inTail = 0;

// The app pulse being played (never blocks, so "stop" is obeyed at once)
uint8_t  appMask = 0, appDuty = 0, appStrength = 60;
int      appLeft = 0;
uint32_t appMs = 0, appPhaseEnds = 0;
bool     appOn = false;

const float SWEEP_MS[] = {200, 100, 50, 30, 20, 15, 10, 7, 5, 3, 2, 1};
const uint8_t SWEEP_N = sizeof(SWEEP_MS) / sizeof(SWEEP_MS[0]);

// ---- Lidar ----
const uint8_t SDA_PIN = 6, SCL_PIN = 7;
const uint8_t LIDAR_N = 5;
const uint8_t FRONT_PLACE = 2;
const uint8_t XSHUT_PIN[LIDAR_N] = {18, 19, 22, 20, 21};                  // left, front-left, front, front-right, right
const char* const LIDAR_PLACE[LIDAR_N + 1] = {"left", "front-left", "front", "front-right", "right", "unwired"};
const uint8_t LIDAR_ADDR[LIDAR_N + 1] = {0x30, 0x31, 0x32, 0x33, 0x34, 0x35};   // the last is for a sensor whose XSHUT wire is missing
const uint8_t DEFAULT_ADDR = 0x29;      // every VL53L1X (and the 8x8 sensor) starts here
const uint8_t FRONT8X8_ADDR = 0x2A;     // where the 8x8 front sensor is moved to, out of the way
const uint32_t LIDAR_LOST_MS = 1500;    // no reading for this long = "stopped answering"

VL53L1X  lidar[LIDAR_N + 1];
bool     lidarOk[LIDAR_N + 1] = {false, false, false, false, false, false};
bool     lidarLost[LIDAR_N + 1] = {false, false, false, false, false, false};
uint16_t lidarMm[LIDAR_N + 1];
uint8_t  lidarStatus[LIDAR_N + 1];
uint32_t lidarAt[LIDAR_N + 1];          // when the last reading came in
bool     front8x8 = false;              // the VL53L5CX was seen
int8_t   place8x8 = -1;                 // which place's wire switches it on (-1 = none, or it is always on)
bool     wireUp = false;                // the sensor wires have been started
bool     watching = false;              // "watch" is printing distances
uint32_t watchAt = 0, lidarPollAt = 0;

// ---- PWM (works on Arduino-ESP32 core 2.x and 3.x) ----
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
void pwmSetup(uint8_t i) { ledcAttach(MOTOR_PIN[i], PWM_FREQ, PWM_BITS); }
void pwmWrite(uint8_t i, uint8_t d) { ledcWrite(MOTOR_PIN[i], d); }
#else
void pwmSetup(uint8_t i) { ledcSetup(i, PWM_FREQ, PWM_BITS); ledcAttachPin(MOTOR_PIN[i], i); }
void pwmWrite(uint8_t i, uint8_t d) { ledcWrite(i, d); }
#endif

uint8_t dutyOf(uint8_t i) { return (uint8_t)(((uint32_t)level[i] * 255 + 5) / 10); }   // level 10 -> 255
void allOff() { for (uint8_t i = 0; i < NUM; i++) pwmWrite(i, 0); held = false; appLeft = 0; appOn = false; appMask = 0; }

// App strength 0..100 -> PWM duty, always between APP_MIN_PERCENT and the MAX_LEVEL cap.
uint8_t appDutyOf(int strength) {
  if (strength < 0) strength = 0;
  if (strength > 100) strength = 100;
  uint32_t maxPct = (uint32_t)MAX_LEVEL * 10;
  uint32_t minPct = APP_MIN_PERCENT < maxPct ? APP_MIN_PERCENT : maxPct;
  uint32_t pct = minPct + (maxPct - minPct) * (uint32_t)strength / 100;
  return (uint8_t)(pct * 255 / 100);
}

// Motor mask for a place on the head (0 = left ... 4 = right), using the stored order.
uint8_t placeBit(uint8_t place) { return (uint8_t)(1 << (order[place] - 1)); }

uint8_t maskForDir(const String& d) {
  if (d == "L")   return placeBit(0);
  if (d == "FL")  return placeBit(1);
  if (d == "F")   return placeBit(2);
  if (d == "FR")  return placeBit(3);
  if (d == "R")   return placeBit(4);
  if (d == "B")   return placeBit(0) | placeBit(4);    // five motors across the front: "behind" is both ends
  if (d == "BL")  return placeBit(0);
  if (d == "BR")  return placeBit(4);
  if (d == "ALL") return 0x1F;
  return 0;
}

void appMotors(bool on) {
  for (uint8_t i = 0; i < NUM; i++) if (appMask & (1 << i)) pwmWrite(i, on ? appDuty : 0);
}

void sendStatus(const String& s) {      // hat -> app
  Serial.print("  hat -> app: "); Serial.println(s);
  if (!phoneOn || !statusChar) return;
  String out = s + "\n";
  statusChar->setValue((uint8_t*)out.c_str(), out.length());
  statusChar->notify();
}

String part(const String& msg, int n) { // "P,L,2,200,60": part 1 = L, part 2 = 2 ...
  int start = 0;
  for (int i = 0; i < n; i++) {
    start = msg.indexOf(',', start);
    if (start < 0) return "";
    start++;
  }
  int end = msg.indexOf(',', start);
  return end < 0 ? msg.substring(start) : msg.substring(start, end);
}

void handleApp(String msg) {
  msg.trim();
  msg.toUpperCase();
  Serial.print("app -> hat: "); Serial.println(msg);
  char kind = msg.length() ? msg.charAt(0) : ' ';
  if (kind == 'H') {
    greet = true;
  } else if (kind == 'P') {
    uint8_t mask = maskForDir(part(msg, 1));
    if (!mask) { sendStatus("E,2"); return; }           // unknown direction
    long n = part(msg, 2).toInt(), ms = part(msg, 3).toInt();
    String st = part(msg, 4);
    if (n < 1) n = 1;
    if (n > 10) n = 10;
    if (ms < 20) ms = 20;
    if (ms > (long)APP_MAX_PULSE_MS) ms = APP_MAX_PULSE_MS;
    allOff();                                           // a new pulse replaces whatever was playing
    appMask = mask; appLeft = (int)n; appMs = (uint32_t)ms;
    appDuty = appDutyOf(st.length() ? st.toInt() : appStrength);
    appOn = true; appPhaseEnds = millis() + appMs;
    appMotors(true);
  } else if (kind == 'X') {
    allOff();
  } else if (kind == 'S') {
    appStrength = (uint8_t)constrain(part(msg, 1).toInt(), 0, 100);
  } else if (kind == 'G' || kind == 'N') {
    // obstacle range and guiding on/off: accepted, used once the sensors are added
  } else {
    sendStatus("E,1");                                  // unknown message
  }
}

class ServerEvents : public BLEServerCallbacks {
  void onConnect(BLEServer* s) override { phoneOn = true; }
  void onDisconnect(BLEServer* s) override { phoneOn = false; phoneLeft = true; }
};

class CommandEvents : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    String value = c->getValue();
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

void bluetoothSetup() {
  BLEDevice::init("Vibey");
  BLEServer* server = BLEDevice::createServer();
  server->setCallbacks(new ServerEvents());
  BLEService* service = server->createService(SERVICE_UUID);
  BLECharacteristic* command = service->createCharacteristic(
    COMMAND_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  command->setCallbacks(new CommandEvents());
  statusChar = service->createCharacteristic(STATUS_UUID, BLECharacteristic::PROPERTY_NOTIFY);
#ifdef VIBEY_ADD_2902
  statusChar->addDescriptor(new BLE2902());
#endif
  service->start();
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
}

// Called from loop(): app messages, the app pulse, and tidying up after a disconnect.
void bluetoothLoop() {
  if (phoneLeft) {
    phoneLeft = false;
    allOff();                                           // safety: never keep buzzing with no phone
    Serial.println("Phone disconnected. The hat is visible as Vibey again.");
    delay(200);
    BLEDevice::startAdvertising();
  }
  static bool wasOn = false;
  if (phoneOn != wasOn) { wasOn = phoneOn; if (phoneOn) Serial.println("Phone connected."); }
  while (inTail != inHead) {
    String msg = inbox[inTail];
    inTail = (inTail + 1) % 8;
    handleApp(msg);
  }
  if (greet) {
    greet = false;
    delay(150);                                         // give the phone a moment to start listening
    sendStatus("V,1,5");                                // message format 1, five motors
  }
  if (appLeft > 0 && (int32_t)(millis() - appPhaseEnds) >= 0) {
    if (appOn) { appMotors(false); appOn = false; appLeft--; appPhaseEnds = millis() + appMs; }   // gap as long as the pulse
    else       { appMotors(true);  appOn = true;  appPhaseEnds = millis() + appMs; }
  }
}


// One buzz of the motors in `mask`: on for `ms`, then off. Nothing is printed or checked
// while they are on, so the length is not disturbed.
void pulse(uint8_t mask, float ms) {
  uint32_t us = (uint32_t)(ms * 1000.0f + 0.5f);
  if (us < 1) us = 1;
  for (uint8_t i = 0; i < NUM; i++) if (mask & (1 << i)) pwmWrite(i, dutyOf(i));
  if (us >= 20000) delay(us / 1000); else delayMicroseconds(us);
  for (uint8_t i = 0; i < NUM; i++) pwmWrite(i, 0);
}

bool interrupted() {            // true (and clears the input) if a key was typed, or the app sent something
  if (inTail != inHead) return true;
  if (Serial.available()) {
    while (Serial.available()) Serial.read();
    return true;
  }
  return false;
}

bool waitMs(float ms) {         // pause that a typed key can cut short; false if interrupted
  uint32_t t0 = millis();
  uint32_t total = (uint32_t)(ms + 0.5f);
  while (millis() - t0 < total) {
    if (interrupted()) return false;
    delay(1);
  }
  return true;
}

// ---------------------------------------------------------------- lidar ----
bool i2cPresent(uint8_t addr) { Wire.beginTransmission(addr); return Wire.endTransmission() == 0; }

// The two-byte "what chip am I" number of a VL53L1-family sensor (0xEACC for a VL53L1X), or -1 if no answer.
long readModelId(uint8_t addr) {
  Wire.beginTransmission(addr);
  Wire.write((uint8_t)0x01); Wire.write((uint8_t)0x0F);
  if (Wire.endTransmission() != 0) return -1;
  if (Wire.requestFrom(addr, (uint8_t)2) != 2) return -1;
  uint8_t hi = Wire.read(), lo = Wire.read();
  return ((long)hi << 8) | lo;
}

bool write8x8(uint8_t addr, uint16_t reg, uint8_t v) {
  Wire.beginTransmission(addr);
  Wire.write((uint8_t)(reg >> 8)); Wire.write((uint8_t)(reg & 0xFF)); Wire.write(v);
  return Wire.endTransmission() == 0;
}
int read8x8(uint8_t addr, uint16_t reg) {
  Wire.beginTransmission(addr);
  Wire.write((uint8_t)(reg >> 8)); Wire.write((uint8_t)(reg & 0xFF));
  if (Wire.endTransmission() != 0) return -1;
  if (Wire.requestFrom(addr, (uint8_t)1) != 1) return -1;
  return Wire.read();
}
// Is the chip at this address the 8x8 front sensor (VL53L5CX)? Same check as ST's own driver.
bool is8x8(uint8_t addr) {
  if (!write8x8(addr, 0x7FFF, 0x00)) return false;
  int id = read8x8(addr, 0x0000), rev = read8x8(addr, 0x0001);
  write8x8(addr, 0x7FFF, 0x02);
  return id == 0xF0 && rev == 0x02;
}
void move8x8(uint8_t from, uint8_t to) {      // give the 8x8 sensor another address (until it loses power)
  write8x8(from, 0x7FFF, 0x00);
  write8x8(from, 0x0004, to);
  write8x8(to, 0x7FFF, 0x02);
}

void printHex(long v, uint8_t digits) {
  Serial.print("0x");
  for (int8_t d = digits - 1; d >= 0; d--) Serial.print("0123456789ABCDEF"[(v >> (4 * d)) & 0xF]);
}

bool startLidar(uint8_t i) {            // the sensor is at the default address: set it up and move it to its own
  lidar[i] = VL53L1X();                 // start from scratch: after a re-check the sensor is back at the default address
  lidar[i].setBus(&Wire);
  lidar[i].setTimeout(200);
  if (!lidar[i].init()) return false;
  lidar[i].setAddress(LIDAR_ADDR[i]);
  lidar[i].setDistanceMode(VL53L1X::Long);
  lidar[i].setMeasurementTimingBudget(50000);
  lidar[i].startContinuous(50);
  lidarOk[i] = true; lidarLost[i] = false; lidarAt[i] = millis(); lidarMm[i] = 0; lidarStatus[i] = 255;
  return true;
}

void doScan() {
  if (!wireUp) { Serial.println("The sensor wires have not been started. Type lidar first."); return; }
  Serial.print("Addresses answering on SDA/SCL:");
  uint8_t n = 0;
  for (uint8_t a = 8; a < 120; a++) if (i2cPresent(a)) { Serial.print(" "); printHex(a, 2); n++; }
  Serial.println(n ? "" : " none");
}

// Look for the sensors and say plainly what was and was not found.
void lidarSetup() {
  Serial.println();
  Serial.println("--- Lidar check ---");
  for (uint8_t i = 0; i <= LIDAR_N; i++) { lidarOk[i] = false; lidarLost[i] = false; }
  front8x8 = false; place8x8 = -1;
  for (uint8_t i = 0; i < LIDAR_N; i++) { pinMode(XSHUT_PIN[i], OUTPUT); digitalWrite(XSHUT_PIN[i], LOW); }   // all five switched off
  if (wireUp) { Wire.end(); wireUp = false; }
  delay(20);

  // 1. Are the two data wires alive? Every sensor board pulls them up to 3.3 V. With a weak pull-down
  //    from this board, a wire that still reads low has no powered sensor on it (or is shorted to GND).
  pinMode(SDA_PIN, INPUT_PULLDOWN); pinMode(SCL_PIN, INPUT_PULLDOWN);
  delay(5);
  bool sdaUp = digitalRead(SDA_PIN), sclUp = digitalRead(SCL_PIN);
  pinMode(SDA_PIN, INPUT); pinMode(SCL_PIN, INPUT);
  Serial.print("SDA wire (GPIO"); Serial.print(SDA_PIN); Serial.println(sdaUp ? "): alive" : "): DEAD - no powered sensor is pulling it up");
  Serial.print("SCL wire (GPIO"); Serial.print(SCL_PIN); Serial.println(sclUp ? "): alive" : "): DEAD - no powered sensor is pulling it up");
  if (!sdaUp || !sclUp) {
    Serial.println("No sensor can be found until both are alive. Check, in this order: 3V3 and GND reach the sensors,");
    Serial.println("then that SDA goes to GPIO6 and SCL to GPIO7, then for a short between a data wire and GND.");
    Serial.println("--- Lidar check done: 0 sensors working ---");
    return;
  }
  Wire.begin(SDA_PIN, SCL_PIN, 100000);
  Wire.setTimeOut(50);
  wireUp = true;

  // 2. With all five switched off, nothing with an XSHUT wire should answer.
  if (i2cPresent(FRONT8X8_ADDR) && is8x8(FRONT8X8_ADDR)) {       // an always-on 8x8 sensor that was already moved aside by an earlier check
    front8x8 = true; place8x8 = FRONT_PLACE;
    Serial.println("front: 8x8 sensor (VL53L5CX) found (always on). It is not read by this test yet.");
  }
  if (i2cPresent(DEFAULT_ADDR)) {
    long id = readModelId(DEFAULT_ADDR);
    if (id == 0xEACC) {
      Serial.println("A lidar answers even though all five are switched off, so its XSHUT wire is not connected");
      Serial.println("(or goes to a different pin). It still works and is shown as \"unwired\", but I cannot tell which place it is.");
      if (!startLidar(LIDAR_N)) Serial.println("  ...and it did not start properly.");
      else if (i2cPresent(DEFAULT_ADDR)) Serial.println("  More than one sensor has no XSHUT wire. They talk over each other: readings will be wrong until each has its own.");
    } else if (is8x8(DEFAULT_ADDR)) {
      move8x8(DEFAULT_ADDR, FRONT8X8_ADDR);
      front8x8 = i2cPresent(FRONT8X8_ADDR);
      if (front8x8) place8x8 = FRONT_PLACE;
      Serial.println(front8x8 ? "front: 8x8 sensor (VL53L5CX) found (always on). It is not read by this test yet."
                              : "front: 8x8 sensor (VL53L5CX) seen, but it would not move out of the way. The others may fail.");
    } else {
      Serial.print("Something answers at the lidar address that is not a VL53L1X. Chip number ");
      printHex(id < 0 ? 0 : id, 4); Serial.println(". Tell Claude this number.");
    }
  }

  // 3. Switch the five on one at a time. Each starts at the default address and is moved to its own.
  uint8_t working = lidarOk[LIDAR_N] ? 1 : 0;
  bool working8x8 = false;
  for (uint8_t i = 0; i < LIDAR_N; i++) {
    if (front8x8 && i == place8x8) continue;                       // the front place is the always-on 8x8 sensor, already reported
    digitalWrite(XSHUT_PIN[i], HIGH);
    delay(10);
    Serial.print(LIDAR_PLACE[i]); Serial.print(" (XSHUT on GPIO"); Serial.print(XSHUT_PIN[i]); Serial.print("): ");
    if (!i2cPresent(DEFAULT_ADDR) && place8x8 < 0 && !front8x8 && i2cPresent(FRONT8X8_ADDR) && is8x8(FRONT8X8_ADDR)) {
      front8x8 = true; place8x8 = i; working8x8 = true;           // the 8x8 sensor, already moved aside by an earlier check
      Serial.println("8x8 sensor (VL53L5CX) found. It is not read by this test yet.");
      continue;
    }
    if (!i2cPresent(DEFAULT_ADDR)) {
      Serial.println("NOT FOUND. Check this sensor's XSHUT wire first, then its VIN, GND, SDA and SCL joints.");
      digitalWrite(XSHUT_PIN[i], LOW);
      continue;
    }
    long id = readModelId(DEFAULT_ADDR);
    if (id != 0xEACC && is8x8(DEFAULT_ADDR)) {                    // the 8x8 sensor, with its LPn wire on this pin
      move8x8(DEFAULT_ADDR, FRONT8X8_ADDR);                        // out of the way; its wire stays high so it keeps the new address
      if (i2cPresent(FRONT8X8_ADDR)) { front8x8 = true; place8x8 = i; working8x8 = true; Serial.println("8x8 sensor (VL53L5CX) found. It is not read by this test yet."); }
      else { Serial.println("8x8 sensor (VL53L5CX) seen, but it would not move out of the way."); digitalWrite(XSHUT_PIN[i], LOW); }
      continue;
    }
    if (id != 0xEACC) {
      Serial.print("answers, but is not a VL53L1X. Chip number "); printHex(id < 0 ? 0 : id, 4); Serial.println(". Tell Claude this number.");
      digitalWrite(XSHUT_PIN[i], LOW);
      continue;
    }
    if (!startLidar(i)) {
      Serial.println("answers, but did not start. Usually a weak power or data joint on this sensor.");
      digitalWrite(XSHUT_PIN[i], LOW);
      continue;
    }
    Serial.print("found, now at address "); printHex(LIDAR_ADDR[i], 2); Serial.println();
    working++;
  }
  Serial.print("--- Lidar check done: "); Serial.print(working); Serial.print(" lidar");  Serial.print(working == 1 ? "" : "s");
  Serial.print(" working out of "); Serial.print(LIDAR_N); Serial.print(" places");
  if (front8x8 || working8x8) Serial.print(", plus the 8x8 sensor (seen, not read)");
  Serial.println(". Type watch to see the distances. ---");
}

void printLidarLine() {
  bool any = false;
  for (uint8_t i = 0; i <= LIDAR_N; i++) {
    if (!lidarOk[i]) { if (i < LIDAR_N) { Serial.print(LIDAR_PLACE[i]); Serial.print(i == place8x8 ? " 8x8 (not read)   " : " not found   "); } continue; }
    any = true;
    Serial.print(LIDAR_PLACE[i]); Serial.print(" ");
    if (lidarLost[i]) Serial.print("NO ANSWER");
    else if (lidarStatus[i] == 255) Serial.print("waiting");
    else if (lidarStatus[i] == VL53L1X::RangeValid || lidarStatus[i] == VL53L1X::RangeValidMinRangeClipped || lidarStatus[i] == VL53L1X::RangeValidNoWrapCheckFail) { Serial.print(lidarMm[i]); Serial.print(" mm"); }
    else if (lidarStatus[i] == VL53L1X::OutOfBoundsFail || lidarStatus[i] == VL53L1X::SignalFail) Serial.print("nothing in range");
    else { Serial.print(lidarMm[i]); Serial.print(" mm?"); }       // a reading, but the sensor is not sure of it
    Serial.print("   ");
  }
  if (!any) Serial.print("(no lidar is working: type lidar to check again)");
  Serial.println();
}

// Called from loop(): collect new readings without ever waiting for one.
void lidarLoop() {
  uint32_t now = millis();
  if (wireUp && now - lidarPollAt >= 10) {
    lidarPollAt = now;
    for (uint8_t i = 0; i <= LIDAR_N; i++) {
      if (!lidarOk[i]) continue;
      if (lidarLost[i] && now - lidarAt[i] < 1000) continue;      // a silent sensor is only asked once a second, so it cannot slow the hat down
      if (lidar[i].dataReady() && lidar[i].last_status == 0) {
        lidar[i].read(false);
        lidarMm[i] = lidar[i].ranging_data.range_mm;
        lidarStatus[i] = (uint8_t)lidar[i].ranging_data.range_status;
        lidarAt[i] = now;
        if (lidarLost[i]) { lidarLost[i] = false; Serial.print(LIDAR_PLACE[i]); Serial.println(" lidar is answering again."); }
      } else if (lidarLost[i]) {
        lidarAt[i] = now;                                         // asked and still silent: wait another second
      } else if (now - lidarAt[i] > LIDAR_LOST_MS) {
        lidarLost[i] = true; lidarAt[i] = now;
        Serial.print(LIDAR_PLACE[i]); Serial.println(" lidar has STOPPED ANSWERING (loose wire?).");
      }
    }
  }
  if (watching && now - watchAt >= 250) { watchAt = now; printLidarLine(); }
}

void printNum(float v) {        // 20 -> "20", 2.5 -> "2.5", 0.05 -> "0.05"
  if (v == (float)(long)v) { Serial.print((long)v); return; }
  long whole = (long)v;
  long hundredths = (long)((v - whole) * 100.0f + 0.5f);
  if (hundredths >= 100) { whole++; hundredths -= 100; }
  Serial.print(whole);
  Serial.print(".");
  if (hundredths < 10) Serial.print("0");
  Serial.print(hundredths);
}

void printSel() {
  if (selMask == 0x1F) { Serial.print("all five"); return; }
  bool first = true;
  for (uint8_t i = 0; i < NUM; i++) {
    if (selMask & (1 << i)) {
      if (!first) Serial.print(" ");
      Serial.print("M"); Serial.print(i + 1);
      first = false;
    }
  }
}

void printStatus() {
  Serial.print("Chosen: "); printSel(); Serial.println();
  Serial.print("Strength");
  for (uint8_t i = 0; i < NUM; i++) { Serial.print("  M"); Serial.print(i + 1); Serial.print(" "); Serial.print(level[i]); }
  Serial.println("  (out of 10)");
  Serial.print("Length "); printNum(lenMs); Serial.print(" ms, gap "); printNum(gapMs);
  Serial.print(" ms, "); Serial.print(count); Serial.println(" buzzes per run");
  Serial.print("Order, left to right:");
  for (uint8_t i = 0; i < NUM; i++) { Serial.print(" M"); Serial.print(order[i]); }
  Serial.print("   Bluetooth: "); Serial.println(phoneOn ? "phone connected" : "waiting for the app (shows as Vibey)");
  Serial.print("Lidar: "); printLidarLine();
}

// "order 3 1 2 5 4": each of 1..5 exactly once, wearer's left to right. Saved for next time.
bool setOrder(const String& r) {
  uint8_t o[NUM], n = 0, seen = 0;
  for (unsigned i = 0; i < r.length(); i++) {
    char c = r[i];
    if (c == ' ' || c == ',') continue;
    if (c < '1' || c > '5' || n >= NUM) return false;
    uint8_t bit = 1 << (c - '1');
    if (seen & bit) return false;
    seen |= bit; o[n++] = c - '0';
  }
  if (n != NUM) return false;
  for (uint8_t i = 0; i < NUM; i++) order[i] = o[i];
  prefs.putBytes("order", order, NUM);
  return true;
}

void doFind() {
  allOff();
  Serial.println("Find: the five places on the head, from the wearer's left to right. Type any key to stop.");
  for (uint8_t p = 0; p < NUM; p++) {
    Serial.print(PLACE[p]); Serial.print(" (M"); Serial.print(order[p]); Serial.println(")");
    pulse(placeBit(p), 500);
    if (!waitMs(700)) { Serial.println("Stopped."); return; }
  }
  Serial.println("Find done. If a buzz was in the wrong place, set the order again with: order A B C D E");
}

void printHelp() {
  Serial.println();
  Serial.println("=== Vibey hat: Bluetooth for the app + buzz test + lidar test ===");
  Serial.println("m 1 | m 3 | m 2 4 | m 135 | m all   choose the motor(s) the commands act on");
  Serial.println("b N [MS]   N buzzes on the chosen motor(s), length MS if given, e.g. b 5 20");
  Serial.println("go         repeat: N buzzes of the current length");
  Serial.println("s N        strength 1..7 for the chosen motor(s) (7 = about 70%, the cap for a 3.9 V LiPo)");
  Serial.println("len MS     buzz length in ms, decimals ok (0.05..5000), e.g. len 2.5");
  Serial.println("n N        number of buzzes (1..10000)");
  Serial.println("gap MS     pause between buzzes in ms (0..10000)");
  Serial.println("alt N [MS] N rounds, chosen motors one after the other in order");
  Serial.println("1 2 3 4 5  press a digit alone: that motor buzzes (default 3 x 100 ms, change with n, len, gap)");
  Serial.println("test       M1..M5 one at a time, then all five together");
  Serial.println("order A B C D E   which motor is at left, front-left, front, front-right, right (e.g. order 3 1 2 5 4)");
  Serial.println("find       buzz those five places left to right, to check the order");
  Serial.println("lidar      look for the lidar sensors again     watch   live distances (type anything to stop)");
  Serial.println("scan       list every address answering on the sensor wires");
  Serial.println("sweep      length steps down 200,100,50,30,20,15,10,7,5,3,2,1 ms, 3 buzzes each");
  Serial.println("on / off   hold the chosen motors on (auto-off after 30 s) / everything off");
  Serial.println("status     show settings        help   show this list");
  Serial.println("Type anything while a run is going to stop it.");
  printStatus();
}

bool runBuzzes(uint8_t mask, uint16_t n, float len, float gap) {
  for (uint16_t i = 0; i < n; i++) {
    pulse(mask, len);
    if (i + 1 < n && !waitMs(gap)) return false;
  }
  return true;
}

void doBuzzes() {
  Serial.print("Buzzing "); printSel(); Serial.print(": "); Serial.print(count); Serial.print(" x "); printNum(lenMs); Serial.println(" ms");
  Serial.println(runBuzzes(selMask, count, lenMs, gapMs) ? "Done." : "Stopped.");
}

void doAlt(uint16_t rounds) {
  Serial.print("Taking turns ("); printSel(); Serial.print("): "); Serial.print(rounds); Serial.print(" rounds x "); printNum(lenMs); Serial.println(" ms");
  for (uint16_t r = 0; r < rounds; r++) {
    for (uint8_t i = 0; i < NUM; i++) {
      if (!(selMask & (1 << i))) continue;
      pulse(1 << i, lenMs);
      if (!waitMs(gapMs)) { Serial.println("Stopped."); return; }
    }
  }
  Serial.println("Done.");
}

void doSweep() {
  Serial.print("Sweep on "); printSel(); Serial.println(": 3 buzzes at each length, getting shorter. Note where you stop feeling it. Type anything to stop.");
  for (uint8_t s = 0; s < SWEEP_N; s++) {
    Serial.print("  "); printNum(SWEEP_MS[s]); Serial.println(" ms");
    if (!waitMs(500)) { Serial.println("Stopped."); return; }
    if (!runBuzzes(selMask, 3, SWEEP_MS[s], gapMs)) { Serial.println("Stopped."); return; }
    if (!waitMs(1200)) { Serial.println("Stopped."); return; }
  }
  Serial.println("Sweep done.");
}

// Reads "all" or digits 1..5 (separated by spaces or not). Returns 0 if it is not understood.
uint8_t parseMotors(const String& r) {
  if (r == "all") return 0x1F;
  uint8_t mask = 0;
  for (unsigned i = 0; i < r.length(); i++) {
    char c = r[i];
    if (c == ' ' || c == ',') continue;
    if (c < '1' || c > '5') return 0;
    mask |= (1 << (c - '1'));
  }
  return mask;
}

void doTest() {
  allOff();
  Serial.println("Test: each motor on its own, then all five. Type any key to stop.");
  for (uint8_t i = 0; i < NUM; i++) {
    Serial.print("M"); Serial.print(i + 1); Serial.print(" (GPIO"); Serial.print(MOTOR_PIN[i]); Serial.println(")");
    pulse(1 << i, 500);
    if (!waitMs(500)) { Serial.println("Stopped."); return; }
  }
  Serial.println("All five together");
  pulse(0x1F, 800);
  Serial.println("Test done.");
}

// Press 1..5 on its own: that motor buzzes `count` times for `lenMs` with `gapMs` between (defaults 3 x 100 ms).
// Keys typed while it runs wait in the buffer and run next, so 1 2 3 4 5 typed quickly plays in order.
void keyRun(uint8_t i) {
  allOff();
  Serial.print("M"); Serial.print(i + 1); Serial.print(": "); Serial.print(count); Serial.print(" x "); printNum(lenMs); Serial.println(" ms");
  for (uint16_t k = 0; k < count; k++) {
    pulse(1 << i, lenMs);
    if (k + 1 < count) { if (gapMs >= 20.0f) delay((uint32_t)gapMs); else delayMicroseconds((uint32_t)(gapMs * 1000.0f)); }
  }
}

void handleLine(String s) {
  s.trim();
  s.toLowerCase();
  if (s.length() == 0) return;

  int sp = s.indexOf(' ');
  String cmd = (sp < 0) ? s : s.substring(0, sp);
  String rest = (sp < 0) ? "" : s.substring(sp + 1);
  rest.trim();
  int sp2 = rest.indexOf(' ');
  String a1 = (sp2 < 0) ? rest : rest.substring(0, sp2);
  String a2 = (sp2 < 0) ? "" : rest.substring(sp2 + 1);
  a2.trim();

  // anything that runs a pattern first stops whatever was being held on
  if (cmd == "b" || cmd == "go" || cmd == "alt" || cmd == "sweep" || cmd == "test" || cmd == "find") allOff();

  if (cmd == "m") {
    uint8_t mask = parseMotors(rest);
    if (mask == 0) { Serial.println("Use: m 1, m 3, m 2 4, m 135 or m all   (motors 1..5)"); return; }
    allOff();
    selMask = mask;
    printStatus();
  } else if (cmd == "b") {
    long n = a1.toInt();
    if (n < 1 || n > 10000) { Serial.println("Use: b N [MS]   (N from 1 to 10000)"); return; }
    if (a2.length() > 0) {
      float l = a2.toFloat();
      if (l < 0.05f || l > 5000.0f) { Serial.println("Length must be 0.05..5000 ms"); return; }
      lenMs = l;
    }
    count = (uint16_t)n;
    doBuzzes();
  } else if (cmd == "go") {
    doBuzzes();
  } else if (cmd == "alt") {
    long n = a1.toInt();
    if (n < 1 || n > 10000) { Serial.println("Use: alt N [MS]   (N from 1 to 10000)"); return; }
    if (a2.length() > 0) {
      float l = a2.toFloat();
      if (l < 0.05f || l > 5000.0f) { Serial.println("Length must be 0.05..5000 ms"); return; }
      lenMs = l;
    }
    doAlt((uint16_t)n);
  } else if (cmd == "s" || cmd == "level") {
    long v = a1.toInt();
    if (v < 1 || v > MAX_LEVEL) { Serial.print("Strength must be 1.."); Serial.println(MAX_LEVEL); return; }
    for (uint8_t i = 0; i < NUM; i++) if (selMask & (1 << i)) level[i] = (uint8_t)v;
    printStatus();
  } else if (cmd == "len") {
    float l = a1.toFloat();
    if (l < 0.05f || l > 5000.0f) { Serial.println("Length must be 0.05..5000 ms"); return; }
    lenMs = l;
    printStatus();
  } else if (cmd == "n") {
    long n = a1.toInt();
    if (n < 1 || n > 10000) { Serial.println("Number must be 1..10000"); return; }
    count = (uint16_t)n;
    printStatus();
  } else if (cmd == "gap") {
    float g = a1.toFloat();
    if (g < 0.0f || g > 10000.0f || (g == 0.0f && a1 != "0")) { Serial.println("Gap must be 0..10000 ms"); return; }
    gapMs = g;
    printStatus();
  } else if (cmd == "test") {
    doTest();
  } else if (cmd == "order") {
    if (!setOrder(rest)) { Serial.println("Use: order A B C D E   each of 1..5 once, from the wearer's left to right, e.g. order 3 1 2 5 4"); return; }
    printStatus();
    Serial.println("Saved. Type find to check it.");
  } else if (cmd == "find") {
    doFind();
  } else if (cmd == "lidar") {
    lidarSetup();
  } else if (cmd == "watch") {
    Serial.println("Distances, four times a second. Hold a hand in front of each sensor in turn. Type anything to stop.");
    watching = true; watchAt = millis();
  } else if (cmd == "scan") {
    doScan();
  } else if (cmd == "sweep") {
    doSweep();
  } else if (cmd == "on") {
    allOff();
    for (uint8_t i = 0; i < NUM; i++) if (selMask & (1 << i)) pwmWrite(i, dutyOf(i));
    held = true;
    heldAt = millis();
    Serial.print("Holding "); printSel(); Serial.println(" ON (type off to stop, auto-off after 30 s)");
  } else if (cmd == "off" || cmd == "x" || cmd == "stop") {
    allOff();
    Serial.println("All off.");
  } else if (cmd == "status") {
    printStatus();
  } else if (cmd == "help" || cmd == "?") {
    printHelp();
  } else {
    Serial.print("Unknown command: "); Serial.println(cmd);
    Serial.println("Type help for the list.");
  }
}

void setup() {
  for (uint8_t i = 0; i < NUM; i++) { pinMode(MOTOR_PIN[i], OUTPUT); digitalWrite(MOTOR_PIN[i], LOW); }
  for (uint8_t i = 0; i < NUM; i++) pwmSetup(i);
  allOff();

  Serial.begin(115200);
  uint32_t t0 = millis();
  while (!Serial && millis() - t0 < 3000) delay(10);

  prefs.begin("vibey", false);
  uint8_t saved[NUM];
  if (prefs.getBytes("order", saved, NUM) == NUM) {      // use the saved order only if it is a real 1..5 arrangement
    uint8_t seen = 0;
    for (uint8_t i = 0; i < NUM; i++) if (saved[i] >= 1 && saved[i] <= 5) seen |= 1 << (saved[i] - 1);
    if (seen == 0x1F) for (uint8_t i = 0; i < NUM; i++) order[i] = saved[i];
  }
  bluetoothSetup();
  lidarSetup();
  printHelp();
  Serial.println("Bluetooth is on. In the Vibey app: Connect my cap, then choose Vibey.");
}

void loop() {
  bluetoothLoop();
  lidarLoop();
  if (watching && Serial.available()) {                 // any key stops "watch"
    watching = false;
    delay(20);
    while (Serial.available()) Serial.read();
    line = "";
    Serial.println("Stopped watching.");
  }
  while (Serial.available()) {
    char c = Serial.read();
    if (line.length() == 0 && c >= '1' && c <= '5') { keyRun(c - '1'); }
    else if (c == '\n') { handleLine(line); line = ""; }
    else if (c != '\r' && line.length() < 40) line += c;
  }
  if (held && millis() - heldAt > ON_TIMEOUT_MS) {
    allOff();
    Serial.println("Auto-off after 30 s.");
  }
}
