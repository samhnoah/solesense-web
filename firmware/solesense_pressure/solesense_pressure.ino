// SoleSense pressure-head firmware v0.5.1: rewritten from the ground up.
//
// The pressure head: pressing the filament tip pushes the magnet carriage, on two
// printed spiral springs, towards a fixed 49E Hall sensor. The sensor's voltage
// rises with the push. A calibration table (measured on a balance) turns the change
// in millivolts from the zero into grams-force (gf).
//
// What is new in v0.5
//  - Press detection is a small state machine in press_engine.h (same code runs in
//    the host simulation, tools/engine_sim.cpp):
//      * every spot first waits until the tip is free and still, and takes that as
//        its zero (0.4 s). The zero is then frozen: the bar always follows the press.
//      * 1 g filament: reached on the first clear contact (5 noise sd, at least
//        0.4 mV, held 0.1 s). 1 g is a very light touch, so contact is the target.
//      * 10 g and 75 g: reached at 90 % of the calibrated value, held 0.15 s.
//      * the hold only counts while pressed; a release resets it, so a release or
//        the magnet's bounce after it can never fire "reached".
//      * filter: median of 5 (removes ADC spikes, which the ESP32 makes while the
//        radio sends) then a 100 ms average (cancels hand tremor and mains hum).
//  - The engine is fed inside the 100 Hz sampling tick, so no sample is skipped
//    while the screen redraws.
//  - Calibration check: the hardware design expects about 1-2.5 mV per gf, so 75 gf
//    should read tens of mV. If the table's 75 gf point is under 5 mV the device
//    says CHECK CAL: every touch would read as 75 gf. Settings > Calibrate redoes it.
//  - Settings > Sensor check shows the raw change in mV and the peak of a press.
//  v0.5.1 (after Sam's video of v0.5.0: pressing showed a flat 0.0, so on this
//  unit the voltage FALLS when pressed while the reference table assumed it rises):
//  - Self check before every test: zero, then "press firmly and let go". The device
//    learns which way this unit's signal moves (it depends on how the magnet faces),
//    checks that the sensor responds at all, and saves the direction.
//  - Force uses the size of the table values along the learned direction, so the
//    magnet's polarity can never hide a press again. Calibration also sets it.
//  - Each spot's zero ignores the first 0.3 s (the jolt of the button click).
//  - The screen shows 0.0 for changes inside the noise, so the bar is still at rest.
//
// Unchanged for the apps (docs/DEVICE_PROTOCOL.md): the 20 Hz "dmV:..,gf:.." stream,
// "#" messages, every one-letter command, and the "@" test events. Same pins, same
// screen area (rows UI_TOP..63; the top rows are hidden by the case).
//
// Button: click = next / switch, hold 0.6 s = select (skip during a spot),
// hold 1.5 s = stop / cancel. Serial monitor: 115200 baud, "Newline"; h = help.
//
// Board: ESP32-WROOM-32 dev board ("ESP32 Dev Module"). Libraries: Adafruit SSD1306
// + GFX. The OLED and microSD card are optional.

#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <SD.h>
#include <Preferences.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <math.h>
#include "press_engine.h"

#define FW_VERSION "0.5.1"

// ================================================================ hardware
constexpr uint8_t PIN_HALL = 34;        // ADC1, input only (head plug pin 3)
constexpr uint8_t PIN_MOTOR_GATE = 25;  // head plug pin 4; held low (no vibration)
constexpr uint8_t PIN_BUTTON = 27;      // tactile switch to GND
constexpr uint8_t PIN_SD_CS = 5;        // SD on VSPI: SCK 18, MISO 19, MOSI 23
constexpr uint8_t PIN_SDA = 21, PIN_SCL = 22;

constexpr int OVERSAMPLE = 64;          // ADC reads averaged per sample
constexpr uint32_t SAMPLE_MS = 10;      // 100 Hz samples
constexpr uint32_t REPORT_MS = 50;      // 20 Hz stream and SD log
constexpr uint32_t DISPLAY_MS = 100;    // 10 Hz screen
constexpr uint32_t ZERO_MS = 2000;      // blocking zero (power-on, Zero, t)

constexpr uint32_t SHORT_MAX_MS = 600;  // shorter = click
constexpr uint32_t LONG_MS = 1500;      // hold this long = stop / cancel

// Head detection on GPIO34: the 49E idles near half supply; the vibration head's
// 10 kOhm ID resistor holds the pin near 0 V.
constexpr float VIB_HEAD_MAX_MV = 400, PRESSURE_MIN_MV = 900, PRESSURE_MAX_MV = 2500;
constexpr float ADC_GOOD_MIN_MV = 150, ADC_GOOD_MAX_MV = 2450;

// Screen: the case hides the top rows of the 128x64 OLED; draw in UI_TOP..63.
constexpr int UI_TOP = 16;

// ================================================================ the test
const float TARGETS_GF[3] = {1.0f, 10.0f, 75.0f};
const char *FIL_GRAMS[3] = {"1 g", "10 g", "75 g"};
const char *FIL_COLOR[3] = {"GREEN", "BLUE", "RED"};
const char *LEG_NAME[2] = {"RIGHT", "LEFT"};
constexpr float GAUGE_MAX_GF = 75.0f;
constexpr float CAL_MIN_TOP_MV = 5.0f;  // 75 gf under this = table looks far too small

// Reference calibration (from this unit's earlier table). Used when the device
// has no valid table of its own. Settings > Calibrate replaces it.
const float REF_GF[3] = {1.0f, 10.0f, 75.0f};
const float REF_MV[3] = {0.01f, 0.17f, 1.08f};

// ================================================================ state
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
bool haveOled = false, haveSd = false;
Preferences prefs;

constexpr int MAX_POINTS = 16;
struct Calibration { int n = 0; float dmv[MAX_POINTS]; float gf[MAX_POINTS]; uint16_t count[MAX_POINTS]; } cal;

SignalFilter filter;          // median 5 + 100 ms average
PressEngine engine;           // spot detector
bool engineOn = false;        // feed the engine in the sampling tick
float zeroMv = NAN;           // the zero everything is measured from (tare)
float noiseMv = 0.10f;        // sd at rest, from the last zero
int pressDir = 1;             // +1: mV rises when pressed, -1: falls (learned; kept in flash)
uint32_t sampleSeq = 0;
bool streaming = true, logging = false;
File logFile;
uint32_t lastFlush = 0;

enum Head { HEAD_NONE, HEAD_PRESSURE, HEAD_VIBRATION, HEAD_UNKNOWN };
struct Stats { float mean, sd, minv, maxv; int n; };
struct Reading { Head head; float dmv; float gf; bool over; };
enum BtnEvent { BTN_NONE, BTN_SHORT, BTN_MEDIUM, BTN_LONG };

void background();
void showText(const char *l1, const char *l2, const char *l3, uint32_t ms);
void drawBusy(const char *label, float frac);

// ================================================================ Bluetooth
// Nordic UART service: commands in on RX, text out on TX (20-byte pieces of a line).
#define BLE_SERVICE_UUID "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_RX_UUID      "6E400002-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_TX_UUID      "6E400003-B5A3-F393-E0A9-E50E24DCCA9E"

BLECharacteristic *bleTx = nullptr;
BLEServer *bleServer = nullptr;
volatile bool bleConnected = false, bleNeedAdvertise = false;
volatile uint16_t bleConnId = 0;
bool bleOn = true;
char peerName[22] = "", peerMac[18] = "";
constexpr size_t BLE_CHUNK = 20;
constexpr int RX_N = 256;
volatile char rxRing[RX_N];
volatile int rxHead = 0, rxTail = 0;

// Everything printed goes to USB serial, and to Bluetooth when an app is connected.
class LinkOut : public Print {
 public:
  size_t write(uint8_t c) override { return write(&c, 1); }
  size_t write(const uint8_t *b, size_t n) override {
    Serial.write(b, n);
    if (bleConnected && bleTx) {
      for (size_t i = 0; i < n; i++) {
        if (b[i] == '\r') continue;
        line_ += (char)b[i];
        if (b[i] == '\n' || line_.length() >= 200) send();
      }
    } else {
      line_ = "";
    }
    return n;
  }
 private:
  String line_;
  void send() {
    size_t pos = 0, len = line_.length();
    while (pos < len) {
      size_t m = min(BLE_CHUNK, len - pos);
      bleTx->setValue((uint8_t *)line_.c_str() + pos, m);
      bleTx->notify();
      pos += m;
      if (pos < len) delay(4);
    }
    line_ = "";
  }
} Link;

class BleServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer *, esp_ble_gatts_cb_param_t *p) override {
    bleConnected = true; bleConnId = p->connect.conn_id;
    const uint8_t *m = p->connect.remote_bda;
    snprintf(peerMac, sizeof(peerMac), "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
    peerName[0] = 0;
  }
  void onDisconnect(BLEServer *) override { bleConnected = false; bleNeedAdvertise = bleOn; peerMac[0] = 0; peerName[0] = 0; }
};

class BleRxCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    String v = c->getValue();
    for (size_t i = 0; i < v.length(); i++) {
      int next = (rxHead + 1) % RX_N;
      if (next == rxTail) break;
      rxRing[rxHead] = v[i];
      rxHead = next;
    }
  }
};

void startBle() {
  BLEDevice::init("SoleSense");
  bleServer = BLEDevice::createServer();
  bleServer->setCallbacks(new BleServerCb());
  BLEService *svc = bleServer->createService(BLE_SERVICE_UUID);
  bleTx = svc->createCharacteristic(BLE_TX_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  bleTx->addDescriptor(new BLE2902());
  BLECharacteristic *rx = svc->createCharacteristic(BLE_RX_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  rx->setCallbacks(new BleRxCb());
  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(BLE_SERVICE_UUID);
  adv->setScanResponse(true);
  if (bleOn) BLEDevice::startAdvertising();
}

void bleDisconnect() { if (bleConnected && bleServer) bleServer->disconnect(bleConnId); }

// ================================================================ options + sync
enum RemoteKey { RK_NONE = 0, RK_YES, RK_NO, RK_NEXT, RK_STOP };
volatile int remoteKey = RK_NONE;
volatile bool startReq = false;
uint8_t cfgLegs = 3, cfgFil = 7;  // feet bits 1 right 2 left; filament bits 1/2/4 = 1/10/75 g
const char *curState = "home";

int takeRemote() { int k = remoteKey; remoteKey = RK_NONE; return k; }
void setState(const char *st) { curState = st; Link.printf("@state %s\n", st); }
void sendCfg() { Link.printf("@cfg legs=%d fil=%d bt=%d\n", cfgLegs, cfgFil, bleOn ? 1 : 0); }
int bits(int v) { int n = 0; while (v) { n += v & 1; v >>= 1; } return n; }

void saveCfg() {
  prefs.begin("solesense", false);
  prefs.putUChar("legs", cfgLegs); prefs.putUChar("fil", cfgFil);
  prefs.end();
  sendCfg();
}

void loadCfg() {
  prefs.begin("solesense", true);
  cfgLegs = prefs.getUChar("legs", 3); cfgFil = prefs.getUChar("fil", 7); bleOn = prefs.getUChar("ble", 1) != 0;
  prefs.end();
  if (!(cfgLegs & 3)) cfgLegs = 3;
  if (!(cfgFil & 7)) cfgFil = 7;
}

void setBle(bool on) {
  bleOn = on;
  prefs.begin("solesense", false); prefs.putUChar("ble", on ? 1 : 0); prefs.end();
  if (on) { BLEDevice::startAdvertising(); sendCfg(); }
  else { BLEDevice::stopAdvertising(); bleNeedAdvertise = false; Link.println("@cfg bt=0"); delay(150); bleDisconnect(); }
}

// ================================================================ sensing
float readHallMv() {
  uint32_t sum = 0;
  for (int i = 0; i < OVERSAMPLE; i++) sum += analogReadMilliVolts(PIN_HALL);
  return sum / (float)OVERSAMPLE;
}

// One 10 ms sample: filter it, and feed the spot detector when a spot is running.
void sampleTick() {
  float v = filter.update(readHallMv());
  sampleSeq++;
  if (engineOn) engine.step(v, millis());
}

float filtMv() { return filter.value; }

Head detectHead(float mv) {
  if (isnan(mv)) return HEAD_NONE;
  if (mv < VIB_HEAD_MAX_MV) return HEAD_VIBRATION;
  if (mv >= PRESSURE_MIN_MV && mv <= PRESSURE_MAX_MV) return HEAD_PRESSURE;
  return HEAD_UNKNOWN;
}

const char *headName(Head h) {
  switch (h) {
    case HEAD_PRESSURE: return "PRESSURE";
    case HEAD_VIBRATION: return "VIB/NO HEAD";
    case HEAD_UNKNOWN: return "CHECK SENSOR";
    default: return "---";
  }
}

// Average the filtered signal for ms while the probe is held still.
Stats averageFor(uint32_t ms, const char *label) {
  double sum = 0, sum2 = 0;
  float mn = 1e9f, mx = -1e9f;
  int n = 0;
  uint32_t start = millis(), next = start, nextDraw = start;
  while (millis() - start < ms) {
    uint32_t now = millis();
    if ((int32_t)(now - nextDraw) >= 0) { nextDraw = now + 80; drawBusy(label, (float)(now - start) / ms); }
    if ((int32_t)(now - next) >= 0) {
      next += SAMPLE_MS;
      sampleTick();
      float v = filtMv();
      sum += v; sum2 += (double)v * v; n++;
      mn = fminf(mn, v); mx = fmaxf(mx, v);
    }
  }
  Stats s;
  s.n = n; s.mean = sum / n;
  s.sd = sqrt(fmax(0.0, sum2 / n - (sum / n) * (sum / n)));
  s.minv = mn; s.maxv = mx;
  return s;
}

// ================================================================ calibration
// Points are (mV change from the zero, applied gf); (0, 0) is the zero itself.
// The table is used by size: |mV| must grow with the load. Which way the voltage
// moves (pressDir) is learned by the self check and by calibration, so a magnet
// fitted the other way round still reads correctly.
bool calMonotonic() {
  if (cal.n < 1) return false;
  float prev = 0;
  for (int i = 0; i < cal.n; i++) {
    float x = fabsf(cal.dmv[i]);
    if (x <= prev) return false;
    prev = x;
  }
  return true;
}

// The press direction if the table is usable, 0 if not.
int calDirection() { return calMonotonic() ? pressDir : 0; }

void saveDir() { prefs.begin("solesense", false); prefs.putChar("dir", (int8_t)pressDir); prefs.end(); }

bool calValid() { return cal.n > 0 && calDirection() != 0; }

// mV change at the top of the table (heaviest load), in the force direction.
float topMv() { return calMonotonic() ? fabsf(cal.dmv[cal.n - 1]) : 0; }

// The design expects tens of mV at 75 gf; a table far below that makes every
// touch read as 75 gf.
bool calLooksSmall() { return calValid() && cal.gf[cal.n - 1] >= 50 && topMv() < CAL_MIN_TOP_MV; }

// Piecewise-linear table lookup; *over = beyond the heaviest calibrated load.
float forceFromDelta(float d, bool *over) {
  *over = false;
  int dir = calDirection();
  if (dir == 0 || isnan(d)) return NAN;
  float x = d * dir, px = 0, pg = 0;
  for (int i = 0; i < cal.n; i++) {
    float xi = fabsf(cal.dmv[i]), gi = cal.gf[i];
    if (x <= xi) return (xi - px > 1e-6f) ? pg + (x - px) * (gi - pg) / (xi - px) : gi;
    px = xi; pg = gi;
  }
  *over = true;
  return pg;
}

// mV change (force direction, > 0) for a load: the inverse of forceFromDelta.
float mvForGf(float gf) {
  int dir = calDirection();
  if (dir == 0) return NAN;
  float px = 0, pg = 0;
  for (int i = 0; i < cal.n; i++) {
    float xi = fabsf(cal.dmv[i]), gi = cal.gf[i];
    if (gf <= gi) return (gi - pg > 1e-6f) ? px + (gf - pg) * (xi - px) / (gi - pg) : xi;
    px = xi; pg = gi;
  }
  return px;
}

Reading readNow() {
  Reading r;
  float v = filtMv();
  r.head = detectHead(v);
  r.dmv = v - zeroMv;
  r.gf = forceFromDelta(r.dmv, &r.over);
  return r;
}

// For the screen only: changes inside the noise (3 sd, at least 0.1 mV) show as 0,
// so the bar stays still at rest and moves only for a real press. The stream to the
// apps and the detector use the raw value.
Reading shownNow() {
  Reading r = readNow();
  if (!isnan(r.dmv) && r.dmv * pressDir < fmaxf(3.0f * noiseMv, 0.10f)) { r.gf = isnan(r.gf) ? r.gf : 0; r.over = false; }
  return r;
}

void addPoint(float gf, float dmv) {
  for (int i = 0; i < cal.n; i++) {
    if (fabsf(cal.gf[i] - gf) < 0.001f) {   // same load again: average
      cal.dmv[i] = (cal.dmv[i] * cal.count[i] + dmv) / (cal.count[i] + 1);
      cal.count[i]++;
      return;
    }
  }
  if (cal.n >= MAX_POINTS) { Link.println("# table full"); return; }
  int i = cal.n++;
  while (i > 0 && cal.gf[i - 1] > gf) { cal.gf[i] = cal.gf[i - 1]; cal.dmv[i] = cal.dmv[i - 1]; cal.count[i] = cal.count[i - 1]; i--; }
  cal.gf[i] = gf; cal.dmv[i] = dmv; cal.count[i] = 1;
}

void removePoint(float gf) {
  for (int i = 0; i < cal.n; i++) {
    if (fabsf(cal.gf[i] - gf) < 0.001f) {
      for (int j = i; j < cal.n - 1; j++) { cal.gf[j] = cal.gf[j + 1]; cal.dmv[j] = cal.dmv[j + 1]; cal.count[j] = cal.count[j + 1]; }
      cal.n--;
      return;
    }
  }
}

void sendCal() {
  Link.printf("@cal n=%d ok=%d\n", cal.n, calValid() ? 1 : 0);
  for (int i = 0; i < cal.n; i++) Link.printf("@calpt gf=%.3f dmv=%.3f\n", cal.gf[i], cal.dmv[i]);
}

// learnDir: a measured table also tells which way the voltage moves.
void saveCal(bool learnDir = true) {
  if (learnDir && calMonotonic()) { pressDir = cal.dmv[cal.n - 1] > 0 ? 1 : -1; saveDir(); }
  prefs.begin("solesense", false);
  prefs.putInt("n", cal.n);
  prefs.putBytes("dmv", cal.dmv, sizeof(cal.dmv));
  prefs.putBytes("gf", cal.gf, sizeof(cal.gf));
  prefs.putBytes("cnt", cal.count, sizeof(cal.count));
  prefs.end();
  Link.printf("# saved %d points to flash\n", cal.n);
  sendCal();
}

void loadReferenceCal() {
  cal.n = 3;
  for (int i = 0; i < 3; i++) { cal.gf[i] = REF_GF[i]; cal.dmv[i] = REF_MV[i]; cal.count[i] = 1; }
}

void loadCal() {
  prefs.begin("solesense", true);
  cal.n = constrain(prefs.getInt("n", 0), 0, MAX_POINTS);
  if (cal.n) {
    prefs.getBytes("dmv", cal.dmv, sizeof(cal.dmv));
    prefs.getBytes("gf", cal.gf, sizeof(cal.gf));
    prefs.getBytes("cnt", cal.count, sizeof(cal.count));
  }
  int8_t storedDir = prefs.getChar("dir", 0);
  prefs.end();
  // A light first point can read on the wrong side of the zero (noise): put it
  // just past the zero, on the same side as the heaviest point.
  if (cal.n >= 2) {
    float sgn = cal.dmv[cal.n - 1] >= 0 ? 1.0f : -1.0f;
    if (cal.dmv[0] * sgn <= 0) cal.dmv[0] = 0.01f * sgn;
  }
  if (!calValid()) { loadReferenceCal(); saveCal(false); Link.println("# using the reference calibration"); }
  pressDir = storedDir != 0 ? storedDir : (cal.dmv[cal.n - 1] >= 0 ? 1 : -1);
}

void listCal() {
  int dir = calDirection();
  Link.printf("# zero %.1f mV, noise %.3f mV, %d points, %s\n", zeroMv, noiseMv, cal.n,
              cal.n == 0 ? "uncalibrated" : dir == 0 ? "NOT MONOTONIC - recalibrate"
              : dir > 0 ? "mV rises when pressed" : "mV falls when pressed");
  Link.println("#   gf      dmV   samples");
  for (int i = 0; i < cal.n; i++) Link.printf("# %6.2f  %+8.2f  %d\n", cal.gf[i], cal.dmv[i], cal.count[i]);
  if (calLooksSmall())
    Link.printf("# CHECK CAL: %.0f gf = %.2f mV. The design expects tens of mV, so every touch reads as %.0f gf. Recalibrate on a balance.\n",
                cal.gf[cal.n - 1], topMv(), cal.gf[cal.n - 1]);
}

// Blocking zero (power-on, Zero menu, t). Keeps the old zero if the tip moved.
bool doZero(const char *label, bool force) {
  Stats s = averageFor(ZERO_MS, label);
  float still = fminf(fmaxf(3.0f * noiseMv, 0.15f), 1.0f);
  if (!force && !isnan(zeroMv) && s.sd > still) {
    Link.printf("# zero not steady (sd %.3f mV): kept %.2f mV\n", s.sd, zeroMv);
    return false;
  }
  zeroMv = s.mean;
  noiseMv = fminf(fmaxf(s.sd, 0.02f), 0.6f);
  engine.seedNoise(noiseMv);
  Link.printf("# tare %.2f mV (sd %.3f, p-p %.2f, %d samples)\n", s.mean, s.sd, s.maxv - s.minv, s.n);
  return true;
}

// ================================================================ SD logging
void startLog() {
  if (!haveSd) { Link.println("# no SD card"); return; }
  char name[20];
  for (int i = 1; i < 10000; i++) { snprintf(name, sizeof(name), "/ss_%04d.csv", i); if (!SD.exists(name)) break; }
  logFile = SD.open(name, FILE_WRITE);
  if (!logFile) { Link.println("# could not open log file"); return; }
  logFile.printf("# fw %s zero_mV=%.2f cal_points=%d\n", FW_VERSION, zeroMv, cal.n);
  for (int i = 0; i < cal.n; i++) logFile.printf("# cal gf=%.3f dmV=%.3f n=%d\n", cal.gf[i], cal.dmv[i], cal.count[i]);
  logFile.println("ms,hall_mV,delta_mV,gf,phase");
  logging = true;
  Link.printf("# logging to %s\n", name);
}

void stopLog() { if (logging) { logFile.close(); logging = false; Link.println("# log closed"); } }

// ================================================================ button
struct ButtonState { bool down = false; uint32_t downAt = 0; bool longSent = false; } btn;

// Click and hold 0.6 s fire on release; the 1.5 s hold fires as soon as it is reached.
BtnEvent pollButton() {
  bool d = digitalRead(PIN_BUTTON) == LOW;
  uint32_t now = millis();
  if (d && !btn.down) { btn.down = true; btn.downAt = now; btn.longSent = false; }
  else if (d && btn.down && !btn.longSent && now - btn.downAt >= LONG_MS) { btn.longSent = true; return BTN_LONG; }
  else if (!d && btn.down) {
    btn.down = false;
    uint32_t held = now - btn.downAt;
    if (!btn.longSent && held > 30) return held < SHORT_MAX_MS ? BTN_SHORT : BTN_MEDIUM;
  }
  return BTN_NONE;
}

// Forget a press already in progress (after a blocking step).
void swallowButton() { btn.down = digitalRead(PIN_BUTTON) == LOW; btn.downAt = millis(); btn.longSent = true; }

// ================================================================ display
constexpr int LOGO_X0 = 14, LOGO_X1 = 114, LOGO_STEP = 5, MARK_Y = UI_TOP + 1;

float easeOut(float x) { x = constrain(x, 0.0f, 1.0f); return 1 - (1 - x) * (1 - x); }

void beginScreen() { oled.clearDisplay(); oled.setTextColor(SSD1306_WHITE); oled.setTextSize(1); }

void rightStr(int y, const char *t) { oled.setTextSize(1); oled.setCursor(126 - 6 * (int)strlen(t), y); oled.print(t); }

// The SoleSense mark: a straight filament over a measuring scale with a marker.
void drawMark(float lineFrac, int ticks, int markerX) {
  int len = (int)((LOGO_X1 - LOGO_X0) * lineFrac);
  oled.fillRect(LOGO_X0, MARK_Y + 6, len + 1, 2, SSD1306_WHITE);
  if (lineFrac < 1) oled.fillCircle(LOGO_X0 + len, MARK_Y + 6, 2, SSD1306_WHITE);
  for (int i = 0; i <= 20 && i < ticks; i++) oled.drawFastVLine(LOGO_X0 + i * LOGO_STEP, MARK_Y + 9, (i % 5 == 0) ? 7 : 4, SSD1306_WHITE);
  if (markerX >= 0) oled.fillTriangle(markerX - 3, MARK_Y, markerX + 3, MARK_Y, markerX, MARK_Y + 4, SSD1306_WHITE);
}

void drawSplash(uint32_t t) {
  if (!haveOled) return;
  oled.clearDisplay();
  int ticks = t < 600 ? 0 : (int)((t - 600) / 35) + 1, marker = -1;
  if (t >= 1300) {
    float s = (t - 1300) / 1200.0f;
    float pos = s < 0.6f ? s / 0.6f : 1.0f - 0.5f * easeOut((s - 0.6f) / 0.4f);
    marker = LOGO_X0 + (int)((LOGO_X1 - LOGO_X0) * constrain(pos, 0.0f, 1.0f));
  }
  drawMark(easeOut(t / 700.0f), ticks, marker);
  const char *name = "SoleSense", *tag = "foot sensation tester";
  int chars = t < 1500 ? 0 : min((int)strlen(name), (int)((t - 1500) / 90) + 1);
  int tc = t < 2500 ? 0 : min((int)strlen(tag), (int)((t - 2500) / 25) + 1);
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(2); oled.setCursor(10, 37);
  for (int i = 0; i < chars; i++) oled.print(name[i]);
  oled.setTextSize(1); oled.setCursor(2, 55);
  for (int i = 0; i < tc; i++) oled.print(tag[i]);
  oled.display();
}

void drawBusy(const char *label, float frac) {
  if (!haveOled) return;
  beginScreen();
  oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print(label);
  oled.setTextSize(1); oled.setCursor(2, 38); oled.print("hold still");
  oled.drawRect(2, 52, 124, 8, SSD1306_WHITE);
  oled.fillRect(4, 54, (int)(120 * constrain(frac, 0.0f, 1.0f)), 4, SSD1306_WHITE);
  oled.display();
}

// Gauge on a square-root scale, so 1, 10 and 75 gf all have room.
int gaugeX(float gf) { return (isnan(gf) || gf <= 0) ? 0 : (int)(sqrtf(fminf(gf, GAUGE_MAX_GF) / GAUGE_MAX_GF) * 126); }

void drawGauge(int y, float gf, float target) {
  oled.drawRect(0, y, 128, 8, SSD1306_WHITE);
  oled.fillRect(1, y + 1, gaugeX(gf), 6, SSD1306_WHITE);
  for (int i = 0; i < 3; i++) oled.drawFastVLine(min(gaugeX(TARGETS_GF[i]) + 1, 127), y + 9, 3, SSD1306_WHITE);
  if (target > 0) {
    int tx = min(gaugeX(target) + 1, 127);
    oled.drawFastVLine(tx, y - 3, 14, SSD1306_WHITE);
    if (gaugeX(gf) + 1 >= tx) oled.drawFastVLine(tx, y + 1, 6, SSD1306_BLACK);
  }
}

void printForce(const Reading &r, int size) {
  oled.setTextSize(size);
  if (r.head != HEAD_PRESSURE) oled.print("--");
  else if (isnan(r.gf)) oled.printf("%+.1f", r.dmv);
  else if (r.over) oled.print("OVER");
  else oled.print(fmaxf(r.gf, 0.0f), r.gf < 10 ? 1 : 0);
}

void showText(const char *l1, const char *l2, const char *l3, uint32_t ms) {
  if (haveOled) {
    beginScreen();
    oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print(l1);
    oled.setTextSize(1); oled.setCursor(2, 38); oled.print(l2); oled.setCursor(2, 48); oled.print(l3);
    oled.display();
  }
  uint32_t start = millis();
  while (millis() - start < ms) background();
  swallowButton();
}

// ================================================================ commands
void printHelp() {
  Link.println(
    "# SoleSense v" FW_VERSION " - commands\n"
    "#   t        zero (tip free, hold still 2 s)\n"
    "#   p <gf>   add a calibration point at the load now on the balance (averages repeats)\n"
    "#   P <gf>   same, replacing an earlier point at that load\n"
    "#   A <gf> <dmV>  add a point by value      l  list the table\n"
    "#   d  delete the heaviest point   x  clear the table   w  save to flash\n"
    "#   n  5 s noise test   s  status   r  stream on/off   g  SD log on/off\n"
    "#   T  start the test   Y / N  felt / not felt   K  next / skip   Q  stop\n"
    "#   S <feet 1-3> <filaments 1-7>   G  settings, calibration and state\n"
    "#   B 0|1  Bluetooth off/on   D  drop the app   C <name>  app name   h  help");
}

void printStatus() {
  Reading r = readNow();
  Link.printf("# fw %s head=%s hall=%.1f mV zero=%.1f delta=%+.2f mV gf=%.2f%s noise=%.3f oled=%d sd=%d log=%d\n",
              FW_VERSION, headName(r.head), filtMv(), zeroMv, r.dmv, r.gf, r.over ? " OVER" : "", noiseMv, haveOled, haveSd, logging);
  if (filtMv() < ADC_GOOD_MIN_MV || filtMv() > ADC_GOOD_MAX_MV) Link.println("# WARNING: outside the ESP32 ADC's accurate window (150-2450 mV)");
  if (calLooksSmall()) Link.println("# CHECK CAL: the table looks far too small; recalibrate");
}

void recordPoint(float gf, bool replace) {
  char label[16]; snprintf(label, sizeof(label), "%.0f gf", gf);
  Stats s = averageFor(ZERO_MS, label);
  float d = s.mean - zeroMv;
  if (replace) removePoint(gf);
  addPoint(gf, d);
  Link.printf("# point %.2f gf -> %+.2f mV (sd %.2f). Type w to save.\n", gf, d, s.sd);
  if (!calValid()) Link.println("# WARNING: table not monotonic; check for stop contact or drift");
}

void handleCommand(char *line) {
  while (*line == ' ') line++;
  char c = line[0];
  float arg = atof(line + 1);
  switch (c) {
    case 't': doZero("ZERO", true); break;
    case 'p': if (arg > 0) recordPoint(arg, false); else Link.println("# usage: p <gf>, gf > 0"); break;
    case 'P':
      if (arg > 0) { recordPoint(arg, true); char l[16]; snprintf(l, sizeof(l), "%.0f gf", arg); showText("RECORDED", l, "", 900); }
      else Link.println("# usage: P <gf>, gf > 0");
      break;
    case 'A': { float g = 0, d = 0; if (sscanf(line + 1, "%f %f", &g, &d) == 2 && g > 0) addPoint(g, d); break; }
    case 'l': listCal(); break;
    case 'd': if (cal.n) { cal.n--; Link.println("# removed the heaviest point"); } break;
    case 'x': cal.n = 0; Link.println("# table cleared (w to save)"); break;
    case 'w': saveCal(); break;
    case 'n': {
      Stats s = averageFor(5000, "NOISE");
      bool o;
      float g1 = forceFromDelta(s.mean - zeroMv, &o), g2 = forceFromDelta(s.mean - zeroMv + s.sd, &o);
      Link.printf("# noise: mean %.2f mV, sd %.3f mV, p-p %.2f mV over %d samples", s.mean, s.sd, s.maxv - s.minv, s.n);
      if (!isnan(g1)) Link.printf(" = about %.2f gf sd", fabsf(g2 - g1));
      Link.println();
      break;
    }
    case 's': printStatus(); break;
    case 'r': streaming = !streaming; break;
    case 'g': logging ? stopLog() : startLog(); break;
    case 'T': if (strcmp(curState, "home") == 0) startReq = true; else Link.println("# busy: start from the home screen"); break;
    case 'Y': remoteKey = RK_YES; break;
    case 'N': remoteKey = RK_NO; break;
    case 'K': remoteKey = RK_NEXT; break;
    case 'Q': remoteKey = RK_STOP; break;
    case 'S': {
      int a = 0, b = 0;
      if (sscanf(line + 1, "%d %d", &a, &b) == 2 && a >= 1 && a <= 3 && b >= 1 && b <= 7) { cfgLegs = a; cfgFil = b; saveCfg(); }
      else Link.println("# usage: S <feet 1-3> <filaments 1-7>");
      break;
    }
    case 'C': {
      char *nm = line + 1; while (*nm == ' ') nm++;
      strncpy(peerName, nm, sizeof(peerName) - 1); peerName[sizeof(peerName) - 1] = 0;
      Link.printf("@link name=SoleSense fw=%s id=%s\n", FW_VERSION, peerMac);
      break;
    }
    case 'B': setBle(arg != 0); break;
    case 'D': bleDisconnect(); break;
    case 'G': sendCfg(); sendCal(); Link.printf("@state %s\n", curState); break;
    case 'h': case '?': printHelp(); break;
    case 0: break;
    default: Link.println("# unknown command, h for help");
  }
}

void feedCommandChar(char ch) {
  static char buf[40];
  static int len = 0;
  if (ch == '\n' || ch == '\r') { if (len) { buf[len] = 0; handleCommand(buf); len = 0; } }
  else if (len < (int)sizeof(buf) - 1) buf[len++] = ch;
}

void pollSerial() {
  while (Serial.available()) feedCommandChar(Serial.read());
  while (rxTail != rxHead) { char ch = rxRing[rxTail]; rxTail = (rxTail + 1) % RX_N; feedCommandChar(ch); }
}

// Sampling, the 20 Hz stream and the SD log. Every screen loop calls this.
void background() {
  static uint32_t nextSample = 0, nextReport = 0;
  uint32_t now = millis();
  pollSerial();
  if (bleNeedAdvertise) { bleNeedAdvertise = false; delay(300); BLEDevice::startAdvertising(); }
  if ((int32_t)(now - nextSample) >= 0) { nextSample = now + SAMPLE_MS; sampleTick(); }
  if ((int32_t)(now - nextReport) >= 0) {
    nextReport = now + REPORT_MS;
    Reading r = readNow();
    if (streaming) {
      if (isnan(r.gf)) Link.printf("dmV:%.2f\n", r.dmv);
      else Link.printf(r.over ? "dmV:%.2f,gf:%.2f,over:1\n" : "dmV:%.2f,gf:%.2f\n", r.dmv, r.gf);
    }
    if (logging) {
      logFile.printf("%lu,%.2f,%.2f,%.3f,%d\n", (unsigned long)now, filtMv(), r.dmv, r.gf, engineOn ? (int)engine.phase : -1);
      if (now - lastFlush > 1000) { logFile.flush(); lastFlush = now; }
    }
  }
}

// ================================================================ guided calibration
// One load at a time on a balance: press to the load, click, hold still while it
// averages, then "Happy with this?". The first point kept replaces the old table.
void runGuidedCal() {
  setState("cal");
  Link.println("# guided calibration: 1, 10, 75 gf");
  showText("CALIBRATE", "tip free: zeroing", "", 600);
  doZero("ZERO", true);
  bool first = true;
  uint32_t nextDraw = 0;
  for (int k = 0; k < 3;) {
    float target = TARGETS_GF[k];
    float peak = 0;
    swallowButton();
    bool record = false, cancel = false;
    while (!record && !cancel) {
      background();
      Reading r = readNow();
      peak = fmaxf(peak, fabsf(r.dmv));
      BtnEvent ev = pollButton();
      if (ev == BTN_SHORT) record = true;
      if (ev == BTN_LONG) cancel = true;
      if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
        nextDraw = millis() + DISPLAY_MS;
        beginScreen();
        oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.printf("%.0f gf", target);
        char st[8]; snprintf(st, sizeof(st), "%d/3", k + 1); rightStr(UI_TOP + 2, st);
        oled.setTextSize(1);
        oled.setCursor(2, 36); oled.printf("%+.2f mV", r.dmv);
        oled.setCursor(2, 46); oled.print("press on the balance");
        oled.setCursor(2, 56); oled.printf("click at %.0f g", target);
        oled.display();
      }
    }
    if (cancel) { Link.println("# calibration cancelled"); break; }
    char label[16]; snprintf(label, sizeof(label), "%.0f gf", target);
    averageFor(500, label);                       // let the click's jolt settle
    Stats s = averageFor(ZERO_MS, label);
    float d = s.mean - zeroMv;
    Link.printf("# CAL_POINT %.2f gf -> %+.2f mV (sd %.3f)\n", target, d, s.sd);
    if (fabsf(d) < fmaxf(5.0f * noiseMv, 0.25f)) { showText("NO LOAD", "no change seen", "press, then click", 2200); continue; }
    // Happy with this?
    int sel = 0;
    bool decided = false;
    swallowButton();
    while (!decided) {
      background();
      BtnEvent ev = pollButton();
      if (ev == BTN_SHORT) sel = 1 - sel;
      if (ev == BTN_MEDIUM || ev == BTN_LONG) decided = true;
      if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
        nextDraw = millis() + DISPLAY_MS;
        beginScreen();
        oled.setCursor(2, UI_TOP + 1); oled.printf("%.0f gf = %+.2f mV", target, d);
        oled.setCursor(2, 26); oled.print("Happy with this?");
        const char *opt[2] = {"Yes, keep it", "No, do it again"};
        for (int i = 0; i < 2; i++) {
          int y = 37 + i * 9;
          if (i == sel) oled.fillRect(0, y - 1, 128, 9, SSD1306_WHITE);
          oled.setTextColor(i == sel ? SSD1306_BLACK : SSD1306_WHITE);
          oled.setCursor(4, y); oled.print(opt[i]);
        }
        oled.setTextColor(SSD1306_WHITE);
        oled.setCursor(2, 56); oled.print("click:switch hold:ok");
        oled.display();
      }
    }
    if (sel == 1) continue;
    Calibration backup = cal;
    if (first) cal.n = 0;
    removePoint(target);
    addPoint(target, d);
    if (!calValid()) { cal = backup; showText("CHECK", "not above the", "last point; redo", 2500); continue; }
    first = false;
    saveCal();
    Link.printf("# CAL_SAVED %.2f gf\n", target);
    k++;
  }
  listCal();
  if (calLooksSmall()) showText("LOW SIGNAL", "75 g moves < 5 mV", "check magnet gap", 3000);
  setState("settings");
}

// ================================================================ the test
// Order: filament (1, 10, 75 g) -> foot (right, then left) -> spots 1..4.
// The app can drive every screen: K next/skip, Y/N answer, Q stop.

// Message + wait for a click (or K). Hold 1.5 s or Q = stop.
bool waitClick(const char *l1, const char *l2, const char *l3, const char *hint) {
  swallowButton(); takeRemote();
  uint32_t nextDraw = 0;
  while (true) {
    background();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (ev == BTN_LONG || rk == RK_STOP) return false;
    if (ev == BTN_SHORT || ev == BTN_MEDIUM || rk == RK_NEXT) { swallowButton(); return true; }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print(l1);
      oled.setTextSize(1);
      oled.setCursor(2, 37); oled.print(l2);
      oled.setCursor(2, 46); oled.print(l3);
      oled.setCursor(2, 56); oled.print(hint);
      oled.display();
    }
  }
}

void flashReached(float gf) {
  if (haveOled) {
    beginScreen();
    oled.setTextSize(2); oled.setCursor(22, 30); oled.print("REACHED");
    oled.setTextSize(1); oled.setCursor(40, 52); oled.printf("%.1f gf", gf);
    oled.display();
  }
  for (int i = 0; i < 8; i++) {
    if (haveOled) oled.invertDisplay(i % 2 == 0);
    uint32_t t = millis();
    while (millis() - t < 110) background();
  }
  if (haveOled) oled.invertDisplay(false);
}

// "Felt it?" 1 felt, 0 not felt, -1 stop. Click switches, any hold selects.
int askFelt() {
  int sel = 0;
  uint32_t nextDraw = 0;
  swallowButton(); takeRemote();
  Link.println("@ask felt");
  while (true) {
    background();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (rk == RK_STOP) return -1;
    if (rk == RK_YES) return 1;
    if (rk == RK_NO) return 0;
    if (ev == BTN_SHORT) sel = 1 - sel;
    if (ev == BTN_MEDIUM || ev == BTN_LONG) { swallowButton(); return sel == 0 ? 1 : 0; }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print("Felt it?");
      const char *opt[2] = {"Yes, felt it", "No, not felt"};
      oled.setTextSize(1);
      for (int i = 0; i < 2; i++) {
        int y = 37 + i * 9;
        if (i == sel) oled.fillRect(0, y - 1, 128, 9, SSD1306_WHITE);
        oled.setTextColor(i == sel ? SSD1306_BLACK : SSD1306_WHITE);
        oled.setCursor(4, y); oled.print(opt[i]);
      }
      oled.setTextColor(SSD1306_WHITE);
      oled.setCursor(2, 56); oled.print("click:switch hold:ok");
      oled.display();
    }
  }
}

int overPresses = 0;  // presses that went past the top of the table (calibration check)

// Before every test: zero, then one firm press and release. Learns which way this
// unit's signal moves when pressed and confirms the sensor responds at all.
// Returns 1 done, 0 skipped (click / K: keep the saved direction), -1 stop.
int selfCheck() {
  Link.println("# self check: tip free, then press the tip firmly and let go");
  showText("SELF CHECK", "tip free: zeroing", "", 400);
  doZero("ZERO", true);
  float thr = fmaxf(6.0f * noiseMv, 0.30f);
  while (true) {
    float peak = 0;
    bool seen = false;
    uint32_t t0 = millis(), nextDraw = 0;
    swallowButton(); takeRemote();
    while (true) {
      background();
      BtnEvent ev = pollButton();
      int rk = takeRemote();
      if (ev == BTN_LONG || rk == RK_STOP) return -1;
      if (ev == BTN_SHORT || ev == BTN_MEDIUM || rk == RK_NEXT) { Link.println("# self check skipped"); return 0; }
      float d = filtMv() - zeroMv;
      if (fabsf(d) > fabsf(peak)) peak = d;
      if (fabsf(peak) >= thr) seen = true;
      if (seen && fabsf(d) < 0.3f * thr) break;            // pressed, then let go
      if (!seen && millis() - t0 > 20000) break;           // nothing in 20 s
      if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
        nextDraw = millis() + DISPLAY_MS;
        beginScreen();
        oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print(seen ? "LET GO" : "PRESS");
        oled.setTextSize(1);
        oled.setCursor(2, 36); oled.print(seen ? "release the tip" : "press the tip firmly");
        oled.setCursor(2, 46); oled.printf("%+.2f mV", d);
        oled.setCursor(2, 56); oled.print("click:skip hold:stop");
        oled.display();
      }
    }
    if (!seen) {
      Link.printf("# self check: NO RESPONSE: the sensor did not move (largest change %+.2f mV)\n", peak);
      if (!waitClick("NO SIGNAL", "the sensor did not", "move: check the head", "click:retry hold:stop")) return -1;
      doZero("ZERO", true);
      continue;
    }
    int dir = peak > 0 ? 1 : -1;
    Link.printf("# self check: a firm press moved the sensor %+.2f mV (mV %s when pressed)\n", peak, dir > 0 ? "rises" : "falls");
    if (dir != pressDir) {
      pressDir = dir; saveDir();
      Link.printf("# press direction learned and saved: mV %s when pressed\n", dir > 0 ? "rises" : "falls");
    }
    if (calLooksSmall() && fabsf(peak) > 3.0f * topMv())
      Link.printf("# CHECK CAL: a firm press gave %.2f mV but the table's %.0f gf is %.2f mV\n", fabsf(peak), cal.gf[cal.n - 1], topMv());
    showText("CHECK OK", dir > 0 ? "signal rises" : "signal falls", "when pressed", 900);
    return 1;
  }
}

// One spot. Returns 1 felt, 0 not felt, 2 skipped, -1 stop.
int runSpot(int f, int l, int spot, int n, int total) {
  float target = TARGETS_GF[f];
  float td = mvForGf(target);
  if (isnan(td) || td <= 0) td = 0.17f;
  int dir = calDirection(); if (dir == 0) dir = 1;

  // ---- 1. tip free and still: this spot's zero
  Link.println("@zero");
  swallowButton(); takeRemote();
  engine.base = zeroMv;                         // the latest zero: a tip held down is refused
  engine.beginSpot(td, f == 0, dir, millis());
  engineOn = true;
  uint32_t nextDraw = 0;
  while (engine.phase == PressEngine::ARMING) {
    background();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (ev == BTN_LONG || rk == RK_STOP) { engineOn = false; return -1; }
    if (ev == BTN_MEDIUM || rk == RK_NEXT) { engineOn = false; return 2; }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      oled.setCursor(2, UI_TOP + 1); oled.printf("%s spot %d/4", LEG_NAME[l], spot);
      oled.setTextSize(2); oled.setCursor(2, 30); oled.print("LIFT OFF");
      oled.setTextSize(1); oled.setCursor(2, 48); oled.print("keep the tip still");
      oled.display();
    }
  }
  zeroMv = engine.base;
  noiseMv = engine.noise;
  bool o;
  float trigGf = forceFromDelta(engine.trigMv * dir, &o);  // dir = pressDir
  Link.printf("# spot zero %.2f mV noise %.3f: contact %.2f mV, reached at %.2f mV (%.1f gf) [%lu ms]\n",
              engine.base, engine.noise, engine.contactMv, engine.trigMv, trigGf, (unsigned long)engine.armedMs);
  Link.printf("@step f=%d l=%d s=%d n=%d of=%d\n", f, l, spot, n, total);

  // ---- 2. press until reached
  while (engine.phase != PressEngine::REACHED) {
    background();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (ev == BTN_LONG || rk == RK_STOP) { engineOn = false; return -1; }
    if (ev == BTN_MEDIUM || rk == RK_NEXT) { engineOn = false; return 2; }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      Reading r = shownNow();
      bool ok = r.head == HEAD_PRESSURE;
      beginScreen();
      oled.setCursor(2, UI_TOP + 1); oled.printf("%s spot %d/4", LEG_NAME[l], spot);
      char pr[12]; snprintf(pr, sizeof(pr), "%d/%d", n, total); rightStr(UI_TOP + 1, pr);
      oled.setCursor(2, 27); oled.printf("%s %s", FIL_GRAMS[f], FIL_COLOR[f]);
      oled.setCursor(2, 37); printForce(r, 2);
      char t[14];
      if (f == 0) snprintf(t, sizeof(t), "touch");
      else snprintf(t, sizeof(t), "to %.0f gf", target);
      rightStr(40, t);
      drawGauge(54, ok ? r.gf : 0, target);
      oled.display();
    }
  }
  engineOn = false;
  Reading r = readNow();
  float gfHit = isnan(r.gf) ? 0 : fmaxf(r.gf, 0.0f);
  if (r.over) overPresses++;
  Link.printf("@reached f=%d l=%d s=%d gf=%.2f\n", f, l, spot, gfHit);
  flashReached(gfHit);
  int v = askFelt();
  if (v >= 0) Link.printf("@result f=%d l=%d s=%d v=%d gf=%.2f\n", f, l, spot, v, gfHit);
  return v;
}

void runTest() {
  if (!calValid()) { loadReferenceCal(); saveCal(false); }
  uint8_t legs = cfgLegs, fil = cfgFil;
  int total = bits(legs) * bits(fil) * 4, n = 0, felt = 0, notFelt = 0, skipped = 0;
  bool stopped = false;
  overPresses = 0;
  if (selfCheck() < 0) { Link.println("# test not started"); setState("home"); return; }
  setState("test");
  Link.printf("@start legs=%d fil=%d of=%d\n", legs, fil, total);
  for (int f = 0; f < 3 && !stopped; f++) {
    if (!(fil & (1 << f))) continue;
    Link.printf("@switch fil=%d\n", f);
    char l2[24], l3[24];
    snprintf(l2, sizeof(l2), "%s filament", FIL_COLOR[f]);
    snprintf(l3, sizeof(l3), "start: %s foot", (legs & 1) ? LEG_NAME[0] : LEG_NAME[1]);
    if (!waitClick(FIL_GRAMS[f], l2, l3, "click:go hold:stop")) { stopped = true; break; }
    bool firstLeg = true;
    for (int l = 0; l < 2 && !stopped; l++) {
      if (!(legs & (1 << l))) continue;
      if (!firstLeg) {
        Link.printf("@switch leg=%d\n", l);
        char t[12]; snprintf(t, sizeof(t), "%s FOOT", LEG_NAME[l]);
        snprintf(l3, sizeof(l3), "%s foot", LEG_NAME[l]);
        if (!waitClick(t, "switch to the", l3, "click:go hold:stop")) { stopped = true; break; }
      }
      firstLeg = false;
      for (int spot = 1; spot <= 4; spot++) {
        n++;
        int v = runSpot(f, l, spot, n, total);
        if (v < 0) { stopped = true; break; }
        if (v == 1) felt++;
        else if (v == 0) notFelt++;
        else { skipped++; Link.printf("@result f=%d l=%d s=%d v=2 gf=0\n", f, l, spot); }
      }
    }
  }
  if (overPresses >= 3 && calLooksSmall()) Link.println("# CHECK CAL: presses went past the 75 gf point; recalibrate on a balance");
  if (stopped) {
    Link.println("@stop");
    setState("home");
    showText("STOPPED", "test ended early", "", 1500);
    return;
  }
  Link.printf("@done felt=%d not=%d skip=%d of=%d\n", felt, notFelt, skipped, total);
  char l2[24], l3[24];
  snprintf(l2, sizeof(l2), "felt %d of %d", felt, total);
  snprintf(l3, sizeof(l3), "not felt %d  skip %d", notFelt, skipped);
  setState("home");
  waitClick("DONE", l2, l3, "click: home");
}

// ================================================================ settings screens
void runLive() {
  swallowButton();
  uint32_t nextDraw = 0;
  while (true) {
    background();
    if (pollButton() != BTN_NONE) { swallowButton(); return; }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      Reading r = shownNow();
      beginScreen();
      oled.setCursor(2, UI_TOP + 1); oled.print(r.head == HEAD_PRESSURE ? "LIVE" : headName(r.head));
      rightStr(UI_TOP + 1, "gf");
      oled.setCursor(0, 27); printForce(r, 3);
      drawGauge(54, r.gf, 0);
      oled.display();
    }
  }
}

// Raw change in mV from the zero, and the peak of the last press: shows whether
// the calibration matches what a press really does. Hold = zero again.
void runSensorCheck() {
  swallowButton();
  uint32_t nextDraw = 0;
  float peak = 0;
  while (true) {
    background();
    BtnEvent ev = pollButton();
    if (ev == BTN_SHORT) { swallowButton(); return; }
    if (ev == BTN_MEDIUM || ev == BTN_LONG) { doZero("ZERO", true); peak = 0; swallowButton(); }
    Reading r = readNow();
    if (fabsf(r.dmv) > fabsf(peak)) peak = r.dmv;
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      oled.setCursor(2, UI_TOP + 1); oled.printf("SENSOR %.0f mV", filtMv());
      oled.setTextSize(2); oled.setCursor(2, 27); oled.printf("%+.2f", r.dmv);
      oled.setTextSize(1); rightStr(31, "mV");
      oled.setCursor(2, 45); oled.printf("pk%+.1f 75g=%.1f %s", peak, topMv(), pressDir > 0 ? "up" : "dn");
      oled.setCursor(2, 56); oled.print("click:back hold:zero");
      oled.display();
    }
  }
}

bool confirmClear() {
  swallowButton();
  uint32_t nextDraw = 0;
  while (true) {
    background();
    BtnEvent ev = pollButton();
    if (ev == BTN_SHORT || ev == BTN_LONG) return false;
    if (ev == BTN_MEDIUM) return true;
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print("CLEAR ALL?");
      oled.setTextSize(1);
      oled.setCursor(2, 38); oled.print("the reference table");
      oled.setCursor(2, 47); oled.print("comes back on restart");
      oled.setCursor(2, 56); oled.print("hold:clear click:no");
      oled.display();
    }
  }
}

void showPoints() {
  swallowButton();
  uint32_t nextDraw = 0;
  while (true) {
    background();
    if (pollButton() != BTN_NONE) return;
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      oled.setCursor(2, UI_TOP + 1); oled.printf("POINTS %d", cal.n);
      if (calLooksSmall()) rightStr(UI_TOP + 1, "CHECK");
      if (cal.n == 0) { oled.setCursor(2, 30); oled.print("none yet"); }
      for (int i = 0; i < cal.n && i < 3; i++) { oled.setCursor(2, 27 + i * 9); oled.printf("%5.1f gf %+7.2f mV", cal.gf[i], cal.dmv[i]); }
      oled.setCursor(2, 56); oled.print("click: back");
      oled.display();
    }
  }
}

void showConnection() {
  swallowButton();
  uint32_t nextDraw = 0;
  while (true) {
    background();
    BtnEvent ev = pollButton();
    if (ev == BTN_SHORT) return;
    if (ev == BTN_MEDIUM || ev == BTN_LONG) { if (bleConnected) bleDisconnect(); return; }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      oled.setCursor(2, UI_TOP + 1); oled.print("This: SoleSense v" FW_VERSION);
      oled.setCursor(2, UI_TOP + 11);
      if (!bleOn) oled.print("Bluetooth is off");
      else if (!bleConnected) oled.print("Nobody connected");
      else oled.print(peerName[0] ? peerName : "App connected");
      if (bleOn && bleConnected) { oled.setCursor(2, UI_TOP + 21); oled.print(peerMac); }
      oled.setCursor(2, 56); oled.print(bleConnected ? "click:back hold:drop" : "click: back");
      oled.display();
    }
  }
}

const int N_MENU = 15;
const char *MENU_ITEMS[N_MENU] = {"Feet", "1 g green", "10 g blue", "75 g red", "Calibrate", "Live reading", "Sensor check",
                                  "Zero (tare)", "Noise test", "SD logging", "Show points", "Clear points", "Bluetooth", "Connection", "Back"};

void runMenu() {
  int sel = 0;
  uint32_t nextDraw = 0;
  setState("settings");
  swallowButton();
  while (true) {
    background();
    BtnEvent ev = pollButton();
    if (ev == BTN_SHORT) sel = (sel + 1) % N_MENU;
    if (ev == BTN_MEDIUM || ev == BTN_LONG) {
      switch (sel) {
        case 0: cfgLegs = cfgLegs == 3 ? 1 : cfgLegs == 1 ? 2 : 3; saveCfg(); break;
        case 1: case 2: case 3: {
          uint8_t nf = cfgFil ^ (1 << (sel - 1));
          if (nf == 0) showText("KEEP ONE", "one filament must", "stay on", 1500);
          else { cfgFil = nf; saveCfg(); }
          break;
        }
        case 4: runGuidedCal(); break;
        case 5: runLive(); break;
        case 6: runSensorCheck(); break;
        case 7: doZero("ZERO", true); break;
        case 8: {
          Stats s = averageFor(5000, "NOISE");
          char l2[24], l3[24];
          snprintf(l2, sizeof(l2), "sd %.3f mV", s.sd);
          snprintf(l3, sizeof(l3), "p-p %.2f mV", s.maxv - s.minv);
          showText("NOISE", l2, l3, 3500);
          break;
        }
        case 9: logging ? stopLog() : startLog(); break;
        case 10: showPoints(); break;
        case 11: if (confirmClear()) { cal.n = 0; Link.println("# table cleared (Calibrate to make a new one)"); } break;
        case 12: setBle(!bleOn); break;
        case 13: showConnection(); break;
        case 14: swallowButton(); setState("home"); return;
      }
      swallowButton();
      continue;
    }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      beginScreen();
      int top = constrain(sel - 1, 0, N_MENU - 4);
      for (int row = 0; row < 4; row++) {
        int i = top + row, y = UI_TOP + 2 + row * 9;
        bool on = (i == sel);
        if (on) oled.fillRect(0, y - 1, 128, 9, SSD1306_WHITE);
        oled.setTextColor(on ? SSD1306_BLACK : SSD1306_WHITE);
        oled.setCursor(4, y); oled.print(MENU_ITEMS[i]);
        if (i == 0) rightStr(y, cfgLegs == 3 ? "both" : cfgLegs == 1 ? "right" : "left");
        else if (i >= 1 && i <= 3) rightStr(y, (cfgFil >> (i - 1)) & 1 ? "on" : "off");
        else if (i == 4 && calLooksSmall()) rightStr(y, "CHECK");
        else if (i == 9) rightStr(y, logging ? "ON" : "off");
        else if (i == 12) rightStr(y, bleOn ? (bleConnected ? "on, linked" : "on") : "off");
      }
      oled.setTextColor(SSD1306_WHITE);
      oled.setCursor(2, 56); oled.print("click:next hold:ok");
      oled.display();
    }
  }
}

void drawHomeMenu(int sel) {
  if (!haveOled) return;
  beginScreen();
  oled.setCursor(2, UI_TOP + 1); oled.print("SoleSense");
  rightStr(UI_TOP + 1, !bleOn ? "BT off" : bleConnected ? "BT" : "");
  const char *item[2] = {"Start test", "Settings"};
  for (int i = 0; i < 2; i++) {
    int y = 28 + i * 11;
    if (i == sel) oled.fillRect(0, y - 2, 128, 11, SSD1306_WHITE);
    oled.setTextColor(i == sel ? SSD1306_BLACK : SSD1306_WHITE);
    oled.setCursor(6, y); oled.print(item[i]);
    if (i == 0) rightStr(y, "pressure");
  }
  oled.setTextColor(SSD1306_WHITE);
  oled.setCursor(2, 54);
  if (!calValid()) oled.print("NOT CALIBRATED");
  else if (calLooksSmall()) oled.print("CHECK CAL: Settings");
  else {
    char b[28], fl[12] = "";
    if (cfgFil & 1) strcat(fl, "1");
    if (cfgFil & 2) strcat(fl, fl[0] ? "/10" : "10");
    if (cfgFil & 4) strcat(fl, fl[0] ? "/75" : "75");
    snprintf(b, sizeof(b), "%s  %s g", cfgLegs == 3 ? "R+L" : cfgLegs == 1 ? "R" : "L", fl);
    oled.print(b);
  }
  oled.display();
}

// ================================================================ main
void setup() {
  pinMode(PIN_MOTOR_GATE, OUTPUT);
  digitalWrite(PIN_MOTOR_GATE, LOW);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_HALL, INPUT);
  analogReadResolution(12);                 // default 11 dB: about 0.15-2.45 V usable

  Serial.begin(115200);
  delay(200);
  Link.println("\n# SoleSense pressure-head firmware v" FW_VERSION);

  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.beginTransmission(0x3C);
  if (Wire.endTransmission() == 0 && oled.begin(SSD1306_SWITCHCAPVCC, 0x3C)) haveOled = true;
  Link.printf("# OLED %s\n", haveOled ? "found" : "not found (continuing without it)");
  haveSd = SD.begin(PIN_SD_CS);
  Link.printf("# microSD %s\n", haveSd ? "found" : "not found (continuing without it)");

  loadCal();
  loadCfg();
  startBle();
  Link.println("# Bluetooth: advertising as SoleSense");

  // Logo; the sensor and the filter settle meanwhile.
  uint32_t t0 = millis(), nextFrame = t0, nextSample = t0;
  while (millis() - t0 < 3100) {
    uint32_t now = millis();
    if ((int32_t)(now - nextFrame) >= 0) { nextFrame = now + 30; drawSplash(now - t0); }
    if ((int32_t)(now - nextSample) >= 0) { nextSample = now + SAMPLE_MS; sampleTick(); }
  }
  Link.printf("# head: %s (%.0f mV)\n", headName(detectHead(filtMv())), filtMv());
  doZero("ZERO", true);                     // keep the tip free at power-on
  listCal();
  if (calLooksSmall()) {
    char l2[24]; snprintf(l2, sizeof(l2), "75 g = %.2f mV", topMv());
    showText("CHECK CAL", l2, "Settings>Calibrate", 2500);
  }
  printHelp();
  swallowButton();
}

void loop() {
  static uint32_t nextDisplay = 0;
  static int sel = 0;
  static bool announced = false;
  background();
  if (!announced) { announced = true; sendCfg(); Link.println("@state home"); }
  BtnEvent ev = pollButton();
  if (ev == BTN_SHORT) sel = 1 - sel;
  else if (ev == BTN_MEDIUM || ev == BTN_LONG) { if (sel == 0) runTest(); else runMenu(); swallowButton(); }
  if (startReq) { startReq = false; showText("TEST START", bleConnected ? "from the app" : "", "", 700); runTest(); swallowButton(); }
  uint32_t now = millis();
  if ((int32_t)(now - nextDisplay) >= 0) { nextDisplay = now + DISPLAY_MS; drawHomeMenu(sel); }
}
