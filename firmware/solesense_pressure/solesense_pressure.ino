// SoleSense pressure-head firmware, v0.4.8 (full test flow + app sync, Bluetooth switch, steady-only auto re-zero, capped noise guard, OVER marker, long hold selects)
//
// Reads the 49E Hall sensor in the pressure head, tares it, turns the reading
// into grams-force from a calibration table you measure on a balance, and
// shows/logs the result. Board: ESP32-WROOM-32 dev board ("ESP32 Dev Module").
// Pin map: hardware/docs/WIRING_AND_CALIBRATION.md.
//
// v0.4 is the full test. Power on: logo, then a two-option home menu:
//   Start test   both feet (right first), filaments 1 g green, 10 g blue, 75 g red,
//                4 spots per foot. Press until the target force is reached: the
//                screen flashes, then "Felt it?" (yes / no). Settings lets you
//                choose the feet and filaments. The app can set the same options,
//                start the test and answer, and the device reports every step
//                with "@" lines (see docs/DEVICE_PROTOCOL.md).
//   Settings     feet, filaments, calibrate, live reading, zero, noise, SD, points.
//
// v0.3 adds Bluetooth Low Energy (BLE). The unit advertises as "SoleSense" with
// the Nordic UART service (6E400001-B5A3-F393-E0A9-E50E24DCCA9E). Everything the
// USB serial port prints is also sent over BLE, and the same one-letter
// commands work over both, so the web app can run the calibration from the
// laptop. New command: P <gf> replaces a point instead of averaging into it.
//
// CAL_FIRST_MODE (below) makes the unit start in a guided calibration: wait
// for 1 gf, press onto the balance, click to record, "Happy with this?", then
// 10 gf and 75 gf. Set it to false for the normal home screen at power-on.
//
// v0.2 adds an on-device interface on the 128x64 OLED and the one button:
//
//   power on     animated SoleSense logo, then the tip is zeroed (keep it free)
//   home screen  live pressure in gf with a gauge
//   click        start the test trials (1, 10 and 75 gf)
//   hold 1.5 s   settings menu (calibrate, zero, noise test, SD log, points)
//
//   In menus:   click = next item,  hold 1 s = select.
//   In the calibration: click = save the point at the target load,
//                       hold 1 s = skip this target,  hold 1.5 s = cancel.
//
// The serial commands of v0.1 (t, p, l, d, x, w, n, s, r, g, h) still work and
// the dmV/gf stream for the app is unchanged.
//
// Only the Hall sensor is required. The OLED and microSD card are used if they
// are present and skipped if not.
//
// Serial monitor: 115200 baud, line ending "Newline". Type h for commands.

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

// ---------- Pins (reference wiring) ----------
constexpr uint8_t PIN_HALL = 34;        // ADC1, input only. Harness pin 3.
constexpr uint8_t PIN_MOTOR_GATE = 25;  // Harness pin 4. Held low: no vibration.
constexpr uint8_t PIN_BUTTON = 27;      // Tactile switch to GND.
constexpr uint8_t PIN_SD_CS = 5;        // SD on VSPI: SCK 18, MISO 19, MOSI 23.
constexpr uint8_t PIN_SDA = 21;
constexpr uint8_t PIN_SCL = 22;

// ---------- Sampling ----------
constexpr int OVERSAMPLE = 64;              // ADC reads averaged per sample
constexpr int MA_N = 10;                    // 100 ms moving average: cancels 8-12 Hz hand tremor and 50 Hz mains hum
constexpr uint32_t SAMPLE_MS = 10;          // 100 Hz filter update
constexpr uint32_t REPORT_MS = 50;          // 20 Hz serial / SD output
constexpr uint32_t DISPLAY_MS = 100;        // 10 Hz display refresh
constexpr uint32_t AVERAGE_MS = 2000;       // hold time for tare / cal points

// ---------- Button timing ----------
constexpr uint32_t SHORT_MAX_MS = 600;      // shorter than this = click
constexpr uint32_t SELECT_MS = 1000;        // hold this long = select
constexpr uint32_t LONG_MS = 1500;          // hold this long = menu / cancel

// ---------- Head detection on GPIO34 ----------
// Pressure head: 49E idles at about half supply plus the magnet's field.
// Vibration head: 10 kOhm ID resistor holds the pin near 0 V.
constexpr float VIB_HEAD_MAX_MV = 400;
constexpr float PRESSURE_MIN_MV = 900;
constexpr float PRESSURE_MAX_MV = 2500;
constexpr float ADC_GOOD_MIN_MV = 150;      // ESP32 ADC useful window at 11 dB
constexpr float ADC_GOOD_MAX_MV = 2450;

// ---------- Test / calibration loads ----------
constexpr int N_TARGETS = 3;
const float TARGETS_GF[N_TARGETS] = {1.0f, 10.0f, 75.0f};
constexpr float GAUGE_MAX_GF = 75.0f;

constexpr int MAX_POINTS = 16;

// ---------- Screen alignment on this unit ----------
// The OLED sits slightly behind the case window: from the photos, roughly the
// top 10-14 rows are hidden (the yellow band is mostly cut off). Screens
// written for this unit draw only in rows UI_TOP..63, and keep 2 px side margins.
constexpr int UI_TOP = 16;

// true = at power-on go straight into the on-device guided calibration (1, 10, 75 gf).
// It is also in the settings menu (Settings, Calibrate).
constexpr bool CAL_FIRST_MODE = false;

Adafruit_SSD1306 oled(128, 64, &Wire, -1);
bool haveOled = false;
bool haveSd = false;
Preferences prefs;

// ---------- Calibration table ----------
// Points are (Hall mV change from tare, applied gf). (0, 0) is implicit: it is
// the tare. Repeated loads at the same gf are averaged, so five cycles at
// "p 10" give one averaged 10 gf point.
struct Calibration {
  int n = 0;
  float dmv[MAX_POINTS];
  float gf[MAX_POINTS];
  uint16_t count[MAX_POINTS];
} cal;

float tareMv = NAN;
float filtMv = NAN;      // filtered Hall voltage
float noiseMv = 0.05f;   // sd of the filtered reading at rest, measured at every zero
uint32_t sampleSeq = 0;  // counts filter updates (one every 10 ms)
bool streaming = true;   // print dmV/gf lines for the serial plotter
bool logging = false;
File logFile;
uint32_t lastFlush = 0;

enum Head { HEAD_NONE, HEAD_PRESSURE, HEAD_VIBRATION, HEAD_UNKNOWN };
struct Stats { float mean, sd, minv, maxv; int n; };

// One snapshot of the sensor, ready to show.
struct Reading { Head head; float dmv; float gf; bool over; bool railed; };

enum BtnEvent { BTN_NONE, BTN_SHORT, BTN_MEDIUM, BTN_LONG };

// ---------------------------------------------------------------- Bluetooth
// Nordic UART service: the app writes commands to RX and gets text on TX.
#define BLE_SERVICE_UUID "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_RX_UUID      "6E400002-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_TX_UUID      "6E400003-B5A3-F393-E0A9-E50E24DCCA9E"

BLECharacteristic *bleTx = nullptr;
volatile bool bleConnected = false;
volatile bool bleNeedAdvertise = false;
bool bleOn = true;                         // Bluetooth switch, kept in flash
BLEServer *bleServer = nullptr;
volatile uint16_t bleConnId = 0;
char peerName[22] = "";                   // what the app calls itself (command C)
char peerMac[18] = "";                    // the phone or computer's Bluetooth address
constexpr size_t BLE_CHUNK = 20;          // fits the default 23-byte BLE packet
constexpr int RX_N = 256;
volatile char rxRing[RX_N];
volatile int rxHead = 0, rxTail = 0;

// Text out: always to USB serial, and to BLE when an app is connected.
// Lines are sent whole, in chunks of 20 bytes.
class LinkOut : public Print {
 public:
  size_t write(uint8_t c) override { return write(&c, 1); }
  size_t write(const uint8_t *b, size_t n) override {
    Serial.write(b, n);
    if (bleConnected && bleTx) {
      for (size_t i = 0; i < n; i++) {
        if (b[i] == '\r') continue;
        line_ += (char)b[i];
        if (b[i] == '\n' || line_.length() >= 200) flush();
      }
    } else {
      line_ = "";
    }
    return n;
  }
 private:
  String line_;
  void flush() {
    size_t pos = 0, len = line_.length();
    while (pos < len) {
      size_t m = min(BLE_CHUNK, len - pos);
      bleTx->setValue((uint8_t *)line_.c_str() + pos, m);
      bleTx->notify();
      pos += m;
      if (pos < len) delay(4);            // let a long message drain
    }
    line_ = "";
  }
} Link;

class BleServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer *, esp_ble_gatts_cb_param_t *p) override { bleConnected = true; bleConnId = p->connect.conn_id;
    const uint8_t *m = p->connect.remote_bda;
    snprintf(peerMac, sizeof(peerMac), "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
    peerName[0] = 0; }
  void onDisconnect(BLEServer *) override { bleConnected = false; bleNeedAdvertise = bleOn; peerMac[0] = 0; peerName[0] = 0; }
};

class BleRxCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    String v = c->getValue();
    for (size_t i = 0; i < v.length(); i++) {
      int next = (rxHead + 1) % RX_N;
      if (next == rxTail) break;           // full: drop
      rxRing[rxHead] = v[i];
      rxHead = next;
    }
  }
};

void startBle() {
  BLEDevice::init("SoleSense");
  BLEServer *server = BLEDevice::createServer();
  bleServer = server;
  server->setCallbacks(new BleServerCb());
  BLEService *svc = server->createService(BLE_SERVICE_UUID);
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

void sendCfg();
void setBle(bool on) {
  bleOn = on;
  Preferences p; p.begin("solesense", false); p.putUChar("ble", on ? 1 : 0); p.end();
  if (on) { BLEDevice::startAdvertising(); }
  else { BLEDevice::stopAdvertising(); bleNeedAdvertise = false; Link.println("@cfg bt=0"); delay(150); bleDisconnect(); }
  if (on) sendCfg();
}

// ------------------------------------------------------- test options + sync
// Feet bits: 1 = right, 2 = left. Filament bits: 1 = 1 g, 2 = 10 g, 4 = 75 g.
enum RemoteKey { RK_NONE = 0, RK_YES, RK_NO, RK_NEXT, RK_STOP };
volatile int remoteKey = RK_NONE;     // an answer sent from the app
volatile bool startReq = false;       // the app asked to start the test
uint8_t cfgLegs = 3, cfgFil = 7;
const char *FIL_GRAMS[3] = {"1 g", "10 g", "75 g"};
const char *FIL_COLOR[3] = {"GREEN", "BLUE", "RED"};
const char *LEG_NAME[2] = {"RIGHT", "LEFT"};
const char *curState = "home";

int takeRemote() { int k = remoteKey; remoteKey = RK_NONE; return k; }
void setState(const char *st) { curState = st; Link.printf("@state %s\n", st); }
void sendCfg() { Link.printf("@cfg legs=%d fil=%d bt=%d\n", cfgLegs, cfgFil, bleOn ? 1 : 0); }
void saveCfg() {
  prefs.begin("solesense", false);
  prefs.putUChar("legs", cfgLegs);
  prefs.putUChar("fil", cfgFil);
  prefs.end();
  sendCfg();
}
void loadCfg() {
  prefs.begin("solesense", true);
  cfgLegs = prefs.getUChar("legs", 3);
  cfgFil = prefs.getUChar("fil", 7);
  bleOn = prefs.getUChar("ble", 1) != 0;
  prefs.end();
  if (!(cfgLegs & 3)) cfgLegs = 3;
  if (!(cfgFil & 7)) cfgFil = 7;
}
int bits(int v) { int n = 0; while (v) { n += v & 1; v >>= 1; } return n; }

typedef void (*BusyDraw)(const char *label, float frac);
void drawBusy(const char *label, float frac);
void showText(const char *l1, const char *l2, const char *l3, uint32_t ms);
void background();

// ------------------------------------------------------------------ sensing
float readHallMv() {
  uint32_t sum = 0;
  for (int i = 0; i < OVERSAMPLE; i++) sum += analogReadMilliVolts(PIN_HALL);
  return sum / (float)OVERSAMPLE;
}

// Trimmed moving average of the last 10 samples (100 ms): drops the highest and
// lowest (ADC spikes) and averages the rest. A 100 ms window holds whole cycles of
// 10, 20, 30, 40 and 50 Hz, so hand tremor (8-12 Hz) and mains hum (50 Hz) cancel,
// with only 50 ms of delay.
void updateFilter() {
  static float ring[MA_N];
  static int head = 0, count = 0;
  ring[head] = readHallMv();
  head = (head + 1) % MA_N;
  if (count < MA_N) count++;
  float sum = 0, mn = 1e9f, mx = -1e9f;
  for (int i = 0; i < count; i++) { sum += ring[i]; mn = fminf(mn, ring[i]); mx = fmaxf(mx, ring[i]); }
  filtMv = count >= 4 ? (sum - mn - mx) / (count - 2) : sum / count;
  sampleSeq++;
}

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

// Average the filtered signal for a fixed time while the probe is held still.
Stats averageFor(uint32_t ms, const char *what, BusyDraw draw = drawBusy) {
  double sum = 0, sum2 = 0;
  float mn = 1e9, mx = -1e9;
  int n = 0;
  uint32_t start = millis(), next = start, nextDraw = start;
  while (millis() - start < ms) {
    uint32_t now = millis();
    if ((int32_t)(now - nextDraw) >= 0) {
      nextDraw = now + 80;
      draw(what, (float)(now - start) / ms);
    }
    if ((int32_t)(now - next) >= 0) {
      next += SAMPLE_MS;
      updateFilter();
      sum += filtMv; sum2 += (double)filtMv * filtMv; n++;
      mn = min(mn, filtMv); mx = max(mx, filtMv);
    }
  }
  Stats s;
  s.n = n;
  s.mean = sum / n;
  s.sd = sqrt(max(0.0, sum2 / n - (sum / n) * (sum / n)));
  s.minv = mn; s.maxv = mx;
  return s;
}

// ------------------------------------------------------------- calibration
// +1 if mV rises with force, -1 if it falls (magnet flipped), 0 if invalid.
int calDirection() {
  if (cal.n < 1) return 0;
  // Direction comes from the highest load. A light load can read slightly below
  // the tare (noise), so the first point may be negative.
  int dir = cal.dmv[cal.n - 1] > 0 ? 1 : -1;
  float prev = -1e9f;
  for (int i = 0; i < cal.n; i++) {
    float x = cal.dmv[i] * dir;
    if (x <= prev) return 0;  // not monotonic: refuse to convert
    prev = x;
  }
  return dir;
}

// Piecewise-linear lookup. Sets *over when beyond the largest calibrated load:
// the reading is then not trusted (and may be at the mechanical stop).
float forceFromDelta(float d, bool *over) {
  *over = false;
  int dir = calDirection();
  if (dir == 0) return NAN;
  float x = d * dir, px = 0, pg = 0;
  for (int i = 0; i < cal.n; i++) {
    float xi = cal.dmv[i] * dir, gi = cal.gf[i];
    if (x <= xi) return (xi - px > 1e-6f) ? pg + (x - px) * (gi - pg) / (xi - px) : gi;
    px = xi; pg = gi;
  }
  *over = true;
  return pg;
}

// mV change (in the force direction) for a load, from the table: the inverse of forceFromDelta.
float mvForGf(float gf) {
  int dir = calDirection();
  if (dir == 0 || cal.n == 0) return NAN;
  float px = 0, pg = 0;
  for (int i = 0; i < cal.n; i++) {
    float xi = cal.dmv[i] * dir, gi = cal.gf[i];
    if (gf <= gi) return (gi - pg > 1e-6f) ? px + (gf - pg) * (xi - px) / (gi - pg) : xi;
    px = xi; pg = gi;
  }
  return px;
}

// Smallest force the test can tell from noise: 4 noise sd, in gf.
// mV change at the top of the table (the heaviest calibrated load), 0 if none.
float topMv() {
  int dir = calDirection();
  return (dir == 0 || cal.n == 0) ? 0 : cal.dmv[cal.n - 1] * dir;
}

// The noise guard for the trigger: 4 noise sd, but never more than 30 percent of
// the top of the table, so a bad noise reading can never put the trigger out of reach.
float noiseGuardMv() {
  float g = 4.0f * noiseMv, top = topMv();
  return top > 0 ? fminf(g, 0.3f * top) : g;
}

float floorGf() {
  bool o;
  float g = forceFromDelta(noiseGuardMv() * calDirection(), &o);
  return isnan(g) ? 0 : g;
}

Reading readNow() {
  Reading r;
  r.head = detectHead(filtMv);
  r.dmv = filtMv - tareMv;
  r.gf = forceFromDelta(r.dmv, &r.over);
  r.railed = filtMv < ADC_GOOD_MIN_MV || filtMv > ADC_GOOD_MAX_MV;
  return r;
}

void addPoint(float gf, float dmv) {
  for (int i = 0; i < cal.n; i++) {
    if (fabsf(cal.gf[i] - gf) < 0.001f) {
      cal.dmv[i] = (cal.dmv[i] * cal.count[i] + dmv) / (cal.count[i] + 1);
      cal.count[i]++;
      return;
    }
  }
  if (cal.n >= MAX_POINTS) { Link.println("# table full"); return; }
  int i = cal.n++;
  while (i > 0 && cal.gf[i - 1] > gf) {  // keep sorted by gf
    cal.gf[i] = cal.gf[i - 1]; cal.dmv[i] = cal.dmv[i - 1]; cal.count[i] = cal.count[i - 1];
    i--;
  }
  cal.gf[i] = gf; cal.dmv[i] = dmv; cal.count[i] = 1;
}

void sendCal() {
  Link.printf("@cal n=%d ok=%d\n", cal.n, (cal.n > 0 && calDirection() != 0) ? 1 : 0);
  for (int i = 0; i < cal.n; i++) Link.printf("@calpt gf=%.3f dmv=%.3f\n", cal.gf[i], cal.dmv[i]);
}

void saveCal() {
  prefs.begin("solesense", false);
  prefs.putInt("n", cal.n);
  prefs.putBytes("dmv", cal.dmv, sizeof(cal.dmv));
  prefs.putBytes("gf", cal.gf, sizeof(cal.gf));
  prefs.putBytes("cnt", cal.count, sizeof(cal.count));
  prefs.end();
  Link.printf("# saved %d points to flash\n", cal.n);
  sendCal();
}

void loadCal() {
  prefs.begin("solesense", true);
  cal.n = constrain(prefs.getInt("n", 0), 0, MAX_POINTS);
  if (cal.n) {
    prefs.getBytes("dmv", cal.dmv, sizeof(cal.dmv));
    prefs.getBytes("gf", cal.gf, sizeof(cal.gf));
    prefs.getBytes("cnt", cal.count, sizeof(cal.count));
  }
  prefs.end();
  // The 1 gf point is a light touch and can read at or below the tare (noise).
  // Set it to +0.01 mV, just above zero, so the table starts at the tare and
  // rises. Done once; the result is saved.
  if (cal.n >= 2 && cal.gf[0] < cal.gf[1] && cal.dmv[1] > 0.01f && cal.dmv[0] <= 0) {
    cal.dmv[0] = 0.01f;
    saveCal();
  }
  // Factory table: used when the device has no valid calibration, so it always
  // comes up calibrated. A calibration you save later replaces it.
  if (cal.n == 0 || calDirection() == 0) {
    cal.n = 3;
    cal.gf[0] = 1;  cal.dmv[0] = 0.01f; cal.count[0] = 1;
    cal.gf[1] = 10; cal.dmv[1] = 0.17f; cal.count[1] = 1;
    cal.gf[2] = 75; cal.dmv[2] = 1.08f; cal.count[2] = 1;
    saveCal();
  }
}

void listCal() {
  int dir = calDirection();
  Link.printf("# tare %.1f mV, %d points, %s\n", tareMv, cal.n,
                cal.n == 0 ? "uncalibrated" : dir == 0 ? "NOT MONOTONIC - fix before use"
                : dir > 0 ? "mV rises with force" : "mV falls with force");
  Link.println("#   gf      dmV   samples");
  for (int i = 0; i < cal.n; i++)
    Link.printf("# %6.2f  %+8.2f  %d\n", cal.gf[i], cal.dmv[i], cal.count[i]);
}

void doTare() {
  Stats s = averageFor(AVERAGE_MS, "ZERO");
  tareMv = s.mean;
  noiseMv = fmaxf(s.sd, 0.01f);
  Link.printf("# tare %.2f mV (sd %.3f, p-p %.2f, %d samples)\n", s.mean, s.sd, s.maxv - s.minv, s.n);
}

// Re-zero between tests so each one starts from a clean zero (the Hall output
// drifts a little with temperature). If the new zero is far from the old one the
// tip is probably being pressed, so keep the old zero instead of zeroing on a load.
// Zero only on a steady reading. If the tip is touched or the device moves during
// the 2 s, the reading is unsteady: that would put the zero too high (rest then
// reads a flat 0.0) and make the noise look huge (the trigger then never fires).
// So an unsteady zero is thrown away and tried again, up to 3 times; after that
// the previous zero and noise are kept. Steady = sd no more than twice the last
// noise (at least 0.05 mV), and no more than 10 percent of the top of the table.
bool autoZero() {
  for (int attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) showText("HOLD STILL", "tip free, zeroing", "again", 600);
    Stats s = averageFor(AVERAGE_MS, "ZERO");
    float lim = fmaxf(2.0f * noiseMv, 0.05f), top = topMv();
    if (top > 0) lim = fminf(lim, fmaxf(0.1f * top, 0.05f));
    if (s.sd <= lim) {
      tareMv = s.mean;
      noiseMv = fmaxf(s.sd, 0.01f);
      Link.printf("# tare %.2f mV (auto, sd %.3f, p-p %.2f, %d samples)\n", s.mean, s.sd, s.maxv - s.minv, s.n);
      return true;
    }
    Link.printf("# zero not steady (sd %.3f > %.3f mV), try %d of 3\n", s.sd, lim, attempt);
  }
  Link.printf("# zero kept at %.2f mV: tip not still\n", tareMv);
  return false;
}

// -------------------------------------------------------------- SD logging
void startLog() {
  if (!haveSd) { Link.println("# no SD card"); return; }
  char name[20];
  for (int i = 1; i < 10000; i++) {
    snprintf(name, sizeof(name), "/ss_%04d.csv", i);
    if (!SD.exists(name)) break;
  }
  logFile = SD.open(name, FILE_WRITE);
  if (!logFile) { Link.println("# could not open log file"); return; }
  logFile.printf("# tare_mV=%.2f cal_points=%d\n", tareMv, cal.n);
  for (int i = 0; i < cal.n; i++) logFile.printf("# cal gf=%.3f dmV=%.3f n=%d\n", cal.gf[i], cal.dmv[i], cal.count[i]);
  logFile.println("ms,hall_mV,delta_mV,gf,flag");
  logging = true;
  Link.printf("# logging to %s\n", name);
}

void stopLog() {
  if (logging) { logFile.close(); logging = false; Link.println("# log closed"); }
}

// ------------------------------------------------------------------ button
struct ButtonState { bool down = false; uint32_t downAt = 0; bool longSent = false; } btn;

uint32_t buttonHeldMs() { return btn.down ? millis() - btn.downAt : 0; }

// Call often. Click and medium hold fire on release; the 1.5 s hold fires as
// soon as it is reached so the screen reacts without waiting for release.
BtnEvent pollButton() {
  bool d = digitalRead(PIN_BUTTON) == LOW;
  uint32_t now = millis();
  if (d && !btn.down) {
    btn.down = true; btn.downAt = now; btn.longSent = false;
  } else if (d && btn.down && !btn.longSent && now - btn.downAt >= LONG_MS) {
    btn.longSent = true;
    return BTN_LONG;
  } else if (!d && btn.down) {
    btn.down = false;
    uint32_t held = now - btn.downAt;
    if (!btn.longSent && held > 30) return held < SHORT_MAX_MS ? BTN_SHORT : BTN_MEDIUM;
  }
  return BTN_NONE;
}

// Forget a press that was already in progress (after a blocking step).
void swallowButton() {
  btn.down = digitalRead(PIN_BUTTON) == LOW;
  btn.downAt = millis();
  btn.longSent = true;
}

// ----------------------------------------------------------------- display
// The 128x64 module is single colour. This unit's case hides the top rows, so
// everything is drawn from row UI_TOP down.
constexpr int LOGO_X0 = 14, LOGO_X1 = 114, LOGO_STEP = 5;  // 20 intervals
constexpr int MARK_Y = UI_TOP + 1;                          // mark spans rows 17-32

float easeOut(float x) { x = constrain(x, 0.0f, 1.0f); return 1 - (1 - x) * (1 - x); }

// The SoleSense mark: a straight filament over a measuring scale, with a
// marker that reads along it. ticks = how many scale ticks are drawn.
void drawMark(float lineFrac, int ticks, int markerX) {
  int len = (int)((LOGO_X1 - LOGO_X0) * lineFrac);
  oled.fillRect(LOGO_X0, MARK_Y + 6, len + 1, 2, SSD1306_WHITE);
  if (lineFrac < 1) oled.fillCircle(LOGO_X0 + len, MARK_Y + 6, 2, SSD1306_WHITE);  // the tip leading the line
  for (int i = 0; i <= 20 && i < ticks; i++) {
    int x = LOGO_X0 + i * LOGO_STEP;
    oled.drawFastVLine(x, MARK_Y + 9, (i % 5 == 0) ? 7 : 4, SSD1306_WHITE);
  }
  if (markerX >= 0) oled.fillTriangle(markerX - 3, MARK_Y, markerX + 3, MARK_Y, markerX, MARK_Y + 4, SSD1306_WHITE);
}

void drawSplash(uint32_t t) {
  if (!haveOled) return;
  oled.clearDisplay();
  float line = easeOut(t / 700.0f);
  int ticks = t < 600 ? 0 : (int)((t - 600) / 35) + 1;
  int marker = -1;
  if (t >= 1300) {
    float s = (t - 1300) / 1200.0f;                    // sweep right, then settle mid-scale
    float pos = s < 0.6f ? s / 0.6f : 1.0f - 0.5f * easeOut((s - 0.6f) / 0.4f);
    marker = LOGO_X0 + (int)((LOGO_X1 - LOGO_X0) * constrain(pos, 0.0f, 1.0f));
  }
  drawMark(line, ticks, marker);

  const char *name = "SoleSense";
  int chars = t < 1500 ? 0 : min((int)strlen(name), (int)((t - 1500) / 90) + 1);
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(2);
  oled.setCursor(10, 37);
  for (int i = 0; i < chars; i++) oled.print(name[i]);

  const char *tag = "foot sensation tester";
  int tc = t < 2500 ? 0 : min((int)strlen(tag), (int)((t - 2500) / 25) + 1);
  oled.setTextSize(1);
  oled.setCursor(2, 55);
  for (int i = 0; i < tc; i++) oled.print(tag[i]);
  oled.display();
}

void drawBootBar(const char *, float frac) {
  if (!haveOled) return;
  oled.fillRect(0, 54, 128, 10, SSD1306_BLACK);
  oled.drawRect(0, 56, 128, 6, SSD1306_WHITE);
  oled.fillRect(2, 58, (int)(124 * constrain(frac, 0.0f, 1.0f)), 2, SSD1306_WHITE);
  oled.display();
}

// Generic "hold still" screen with a progress bar.
void drawBusy(const char *label, float frac) {
  if (!haveOled) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print(label);
  oled.setTextSize(1); oled.setCursor(2, 38); oled.print("hold still");
  oled.drawRect(2, 52, 124, 8, SSD1306_WHITE);
  oled.fillRect(4, 54, (int)(120 * constrain(frac, 0.0f, 1.0f)), 4, SSD1306_WHITE);
  oled.display();
}

// Gauge on a square-root scale so 1, 10 and 75 gf all have room.
int gaugeX(float gf) {
  if (isnan(gf) || gf <= 0) return 0;
  return (int)(sqrtf(min(gf, GAUGE_MAX_GF) / GAUGE_MAX_GF) * 126);
}

void drawGauge(int y, float gf, float target) {
  oled.drawRect(0, y, 128, 8, SSD1306_WHITE);
  oled.fillRect(1, y + 1, gaugeX(gf), 6, SSD1306_WHITE);
  for (int i = 0; i < N_TARGETS; i++) oled.drawFastVLine(min(gaugeX(TARGETS_GF[i]) + 1, 127), y + 9, 3, SSD1306_WHITE);
  if (target > 0) {  // target marker: a tall tick through the bar, drawn inverted inside the fill
    int tx = min(gaugeX(target) + 1, 127);
    oled.drawFastVLine(tx, y - 3, 14, SSD1306_WHITE);
    if (gaugeX(gf) + 1 >= tx) oled.drawFastVLine(tx, y + 1, 6, SSD1306_BLACK);
  }
}

// Right-aligned small text on row y.
void rightText(int y, const char *fmt, float v) {
  char b[24]; snprintf(b, sizeof(b), fmt, v);
  oled.setTextSize(1);
  oled.setCursor(126 - 6 * (int)strlen(b), y);
  oled.print(b);
}

void rightStr(int y, const char *t) {
  oled.setTextSize(1);
  oled.setCursor(126 - 6 * (int)strlen(t), y);
  oled.print(t);
}

void drawBigValue(const Reading &r, int y) {
  oled.setTextSize(3);
  oled.setCursor(0, y);
  if (r.head != HEAD_PRESSURE) oled.print("--");
  else if (!isnan(r.gf)) { if (r.over) oled.print(">"); oled.print(r.gf, r.gf < 10 ? 1 : 0); }
  else oled.printf("%+.0f", r.dmv);
  oled.setTextSize(2);
  oled.setCursor(100, y + 7);
  oled.print(!isnan(r.gf) ? "gf" : "mV");
}

void drawHint(const char *idle, const char *holding, uint32_t holdTarget) {
  uint32_t held = buttonHeldMs();
  if (held > 400 && holding) {
    oled.setTextSize(1);
    oled.setCursor(0, 52); oled.print(holding);
    oled.drawRect(0, 62, 128, 2, SSD1306_WHITE);
    oled.fillRect(0, 62, (int)(128.0f * min(held, holdTarget) / holdTarget), 2, SSD1306_WHITE);
  } else {
    oled.setTextSize(1);
    oled.setCursor(0, 56); oled.print(idle);
  }
}

void drawHome(const Reading &r) {
  if (!haveOled) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(2, UI_TOP + 1);
  if (r.head != HEAD_PRESSURE) oled.print(headName(r.head));
  else if (cal.n == 0) oled.print("UNCALIBRATED");
  else if (calDirection() == 0) oled.print("CAL INVALID");
  else oled.print("SoleSense");
  rightStr(UI_TOP + 1, bleConnected ? (logging ? "BT LOG" : "BT") : (logging ? "LOG" : ""));
  drawBigValue(r, 27);
  drawGauge(54, r.gf, 0);
  oled.display();
}

void showText(const char *l1, const char *l2, const char *l3, uint32_t ms) {
  if (haveOled) {
    oled.clearDisplay();
    oled.setTextColor(SSD1306_WHITE);
    oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print(l1);
    oled.setTextSize(1);
    oled.setCursor(2, 38); oled.print(l2);
    oled.setCursor(2, 48); oled.print(l3);
    oled.display();
  }
  uint32_t start = millis();
  while (millis() - start < ms) { background(); }  // keeps the stream alive
  swallowButton();
}

// ---------------------------------------------------------------- commands
void printHelp() {
  Link.println(
    "# SoleSense pressure head - commands\n"
    "#   t        tare (no load, hold still 2 s)\n"
    "#   p <gf>   add calibration point at the load now on the balance, e.g. p 10\n"
    "#   P <gf>   same, but replaces an earlier point at that load\n"
    "#   l        list calibration table      d  delete last-added gf point\n"
    "#   x        clear table                 w  save table to flash\n"
    "#   n        5 s noise test at current load\n"
    "#   s        status line                 r  toggle plotter stream\n"
    "#   g        toggle SD logging           h  this help\n"
    "#   T        start the test        Y / N  felt / not felt\n"
    "#   K        next (switch done)    Q  stop the test\n"
    "#   S <f> <b> set feet (1 right, 2 left, 3 both) and filaments (1, 2, 4 bits)\n"
    "#   G        send settings and state\n"
    "# Button: click = next, hold 1 s = select, hold 1 s = select.");
}

void printStatus() {
  float d = filtMv - tareMv;
  bool over;
  float gf = forceFromDelta(d, &over);
  Link.printf("# head=%s hall=%.1f mV tare=%.1f delta=%+.2f mV gf=%.2f%s oled=%d sd=%d log=%d\n",
                headName(detectHead(filtMv)), filtMv, tareMv, d, gf, over ? " OVER" : "",
                haveOled, haveSd, logging);
  if (filtMv < ADC_GOOD_MIN_MV || filtMv > ADC_GOOD_MAX_MV)
    Link.println("# WARNING: outside the ESP32 ADC's accurate window (150-2450 mV)");
}

void handleCommand(char *line) {
  while (*line == ' ') line++;
  char c = line[0];
  float arg = atof(line + 1);
  switch (c) {
    case 't': doTare(); break;
    case 'p': {
      if (arg <= 0) { Link.println("# usage: p <gf>, gf > 0 (tare is the 0 point)"); break; }
      char label[16]; snprintf(label, sizeof(label), "%.1f gf", arg);
      Stats s = averageFor(AVERAGE_MS, label);
      float d = s.mean - tareMv;
      addPoint(arg, d);
      Link.printf("# point %.2f gf -> %+.2f mV (sd %.2f). Type w to save.\n", arg, d, s.sd);
      if (cal.n > 0 && calDirection() == 0) Link.println("# WARNING: table not monotonic; check for stop contact or drift");
      break;
    }
    case 'P': {
      if (arg <= 0) { Link.println("# usage: P <gf>, gf > 0"); break; }
      char label[16]; snprintf(label, sizeof(label), "%.0f gf", arg);
      Stats s = averageFor(AVERAGE_MS, label);
      float d = s.mean - tareMv;
      for (int i = 0; i < cal.n; i++) {          // drop an earlier point at this load
        if (fabsf(cal.gf[i] - arg) < 0.001f) {
          for (int j = i; j < cal.n - 1; j++) { cal.gf[j] = cal.gf[j + 1]; cal.dmv[j] = cal.dmv[j + 1]; cal.count[j] = cal.count[j + 1]; }
          cal.n--;
          break;
        }
      }
      addPoint(arg, d);
      Link.printf("# point %.2f gf -> %+.2f mV (sd %.2f). Type w to save.\n", arg, d, s.sd);
      showText("RECORDED", label, "", 900);
      break;
    }
    case 'l': listCal(); break;
    case 'd': if (cal.n) { cal.n--; Link.println("# removed highest-gf point"); } break;
    case 'x': cal.n = 0; Link.println("# table cleared (w to save)"); break;
    case 'w': saveCal(); break;
    case 'A': {  // A <gf> <dmv>: add a point (the app restoring a saved calibration)
      float g = 0, d = 0;
      if (sscanf(line + 1, "%f %f", &g, &d) == 2 && g > 0) addPoint(g, d);
      break;
    }
    case 'n': {
      Stats s = averageFor(5000, "NOISE");
      bool o;
      float g1 = forceFromDelta(s.mean - tareMv, &o), g2 = forceFromDelta(s.mean - tareMv + s.sd, &o);
      Link.printf("# noise: mean %.2f mV, sd %.3f mV, p-p %.2f mV over %d samples", s.mean, s.sd, s.maxv - s.minv, s.n);
      if (!isnan(g1)) Link.printf(" = about %.2f gf sd", fabsf(g2 - g1));
      Link.println();
      break;
    }
    case 's': printStatus(); break;
    case 'r': streaming = !streaming; break;
    case 'g': logging ? stopLog() : startLog(); break;
    case 'T':
      if (strcmp(curState, "home") == 0) startReq = true;
      else Link.println("# busy: the test can start from the home screen only");
      break;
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
      Link.printf("@link name=SoleSense fw=0.4.8 id=%s\n", peerMac);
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
  static char buf[32];
  static int len = 0;
  if (ch == '\n' || ch == '\r') {
    if (len) { buf[len] = 0; handleCommand(buf); len = 0; }
  } else if (len < (int)sizeof(buf) - 1) {
    buf[len++] = ch;
  }
}

void pollSerial() {
  while (Serial.available()) feedCommandChar(Serial.read());
  while (rxTail != rxHead) {
    char ch = rxRing[rxTail];
    rxTail = (rxTail + 1) % RX_N;
    feedCommandChar(ch);
  }
}

// Sampling, the serial stream and the SD log. Every screen calls this.
void background() {
  static uint32_t nextSample = 0, nextReport = 0;
  uint32_t now = millis();
  pollSerial();
  if (bleNeedAdvertise) { bleNeedAdvertise = false; delay(300); BLEDevice::startAdvertising(); }
  if ((int32_t)(now - nextSample) >= 0) { nextSample = now + SAMPLE_MS; updateFilter(); }
  if ((int32_t)(now - nextReport) >= 0) {
    nextReport = now + REPORT_MS;
    Reading r = readNow();
    float d = r.dmv, gf = r.gf;
    if (streaming) {
      if (isnan(gf)) Link.printf("dmV:%.2f\n", d);
      else Link.printf(r.over ? "dmV:%.2f,gf:%.2f,over:1\n" : "dmV:%.2f,gf:%.2f\n", d, gf);
    }
    if (logging) {
      const char *flag = r.railed ? "ADC_RAIL" : r.over ? "OVER" : r.head != HEAD_PRESSURE ? "NO_HEAD" : "";
      logFile.printf("%lu,%.2f,%.2f,%.3f,%s\n", (unsigned long)now, filtMv, d, gf, flag);
      if (now - lastFlush > 1000) { logFile.flush(); lastFlush = now; }
    }
  }
}

// ------------------------------------------------------ guided calibration
// One load at a time, for the bench: wait -> press to the scale -> click ->
// record -> "Happy with this?" -> yes (save, next load) or no (redo).
// Everything is drawn in rows UI_TOP..63 only.
void drawGuidedWait(float target, int k, const Reading &r, bool steady) {
  if (!haveOled) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(2);
  oled.setCursor(2, UI_TOP + 2); oled.printf("%.0f gf", target);
  char step[8]; snprintf(step, sizeof(step), "%d/%d", k + 1, N_TARGETS);
  rightStr(UI_TOP + 2, step);
  oled.setTextSize(1);
  oled.setCursor(2, 36); oled.printf("%+.2f mV", r.dmv);
  rightStr(36, steady ? "steady" : "moving");
  oled.setCursor(2, 46); oled.print("press onto the scale");
  oled.setCursor(2, 55); oled.printf("click at %.0f g", target);
  oled.display();
}

void drawGuidedReview(float target, float d, int sel) {
  if (!haveOled) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(2, UI_TOP + 1); oled.printf("%.0f gf = %+.2f mV", target, d);
  oled.setCursor(2, 26); oled.print("Happy with this?");
  oled.setCursor(2, 35); oled.print("click:switch hold:ok");
  const char *opt[2] = {"Yes, keep it", "No, do it again"};
  for (int i = 0; i < 2; i++) {
    int y = 44 + i * 9;
    bool on = (i == sel);
    if (on) oled.fillRect(0, y - 1, 128, 9, SSD1306_WHITE);
    oled.setTextColor(on ? SSD1306_BLACK : SSD1306_WHITE);
    oled.setCursor(4, y); oled.print(opt[i]);
  }
  oled.setTextColor(SSD1306_WHITE);
  oled.display();
}

// Wait for a click. Hold 1.5 s in the waiting screen to zero again.
void runGuidedCal() {
  bool first = true;                 // the first saved point replaces the old table
  uint32_t nextDraw = 0;
  float history[10] = {0}; int hi = 0;
  swallowButton();
  Link.println("# guided calibration: 1, 10, 75 gf");
  for (int k = 0; k < N_TARGETS; ) {
    float target = TARGETS_GF[k];
    // ---- wait for the load, then record on click
    bool record = false;
    while (!record) {
      background();
      Reading r = readNow();
      BtnEvent ev = pollButton();
      if (ev == BTN_LONG) { doTare(); swallowButton(); continue; }
      if (ev == BTN_SHORT) { record = true; continue; }
      if ((int32_t)(millis() - nextDraw) >= 0) {
        nextDraw = millis() + DISPLAY_MS;
        history[hi++ % 10] = r.dmv;
        float lo = history[0], hiV = history[0];
        for (int i = 1; i < 10; i++) { lo = min(lo, history[i]); hiV = max(hiV, history[i]); }
        drawGuidedWait(target, k, r, (hiV - lo) < 0.15f);
      }
    }
    // ---- record: let the click's jolt settle, then average
    char label[16]; snprintf(label, sizeof(label), "%.0f gf", target);
    averageFor(600, label);
    Stats s = averageFor(AVERAGE_MS, label);
    float d = s.mean - tareMv;
    Link.printf("# CAL_POINT %.2f gf -> %+.2f mV (sd %.3f)\n", target, d, s.sd);
    swallowButton();
    if (fabsf(d) < 0.25f) {
      showText("NO LOAD", "no change seen", "press harder, retry", 2500);
      continue;
    }
    // ---- happy with this?
    int sel = 0;
    bool decided = false;
    while (!decided) {
      background();
      BtnEvent ev = pollButton();
      if (ev == BTN_SHORT) sel = 1 - sel;
      if (ev == BTN_MEDIUM || ev == BTN_LONG) decided = true;
      if ((int32_t)(millis() - nextDraw) >= 0) { nextDraw = millis() + DISPLAY_MS; drawGuidedReview(target, d, sel); }
    }
    swallowButton();
    if (sel == 1) { Link.println("# redo"); continue; }
    // ---- yes: keep it
    Calibration backup = cal;
    if (first) cal.n = 0;
    addPoint(target, d);
    if (cal.n > 1 && calDirection() == 0) {
      cal = backup;
      showText("CHECK", "reading not above", "the last point", 3000);
      continue;
    }
    first = false;
    saveCal();
    Link.printf("# CAL_SAVED %.2f gf\n", target);
    k++;
    // ---- saved: wait for a click so the screen can be read
    char nxt[24];
    if (k < N_TARGETS) snprintf(nxt, sizeof(nxt), "click: next %.0f gf", TARGETS_GF[k]);
    else snprintf(nxt, sizeof(nxt), "click: finish");
    char got[24]; snprintf(got, sizeof(got), "%.0f gf stored", target);
    while (true) {
      background();
      if (pollButton() != BTN_NONE) break;
      if ((int32_t)(millis() - nextDraw) >= 0) {
        nextDraw = millis() + DISPLAY_MS;
        if (haveOled) {
          oled.clearDisplay();
          oled.setTextColor(SSD1306_WHITE);
          oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print("SAVED");
          oled.setTextSize(1);
          oled.setCursor(2, 38); oled.print(got);
          oled.setCursor(2, 48); oled.print(nxt);
          oled.display();
        }
      }
    }
    swallowButton();
  }
  Link.println("# guided calibration done");
  listCal();
}

// ------------------------------------------------------------------- the test
// Order: filament (1 g, 10 g, 75 g) -> foot (right, then left) -> spots 1..4.
// Every screen can also be driven from the app (K next, Y/N answer, Q stop).

// Show a message and wait for a click (or K from the app). Hold 1.5 s or Q = stop.
bool waitClick(const char *l1, const char *l2, const char *l3, const char *hint = "click:go hold:stop") {
  swallowButton();
  takeRemote();
  uint32_t nextDraw = 0;
  while (true) {
    background();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (ev == BTN_LONG || rk == RK_STOP) return false;
    if (ev == BTN_SHORT || ev == BTN_MEDIUM || rk == RK_NEXT) { swallowButton(); return true; }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print(l1);
      oled.setTextSize(1);
      oled.setCursor(2, 37); oled.print(l2);
      oled.setCursor(2, 46); oled.print(l3);
      oled.setCursor(2, 56); oled.print(hint);
      oled.display();
    }
  }
}

// The screen flashes when the target force is reached.
void flashReached(float gf) {
  if (haveOled) {
    oled.clearDisplay();
    oled.setTextColor(SSD1306_WHITE);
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

// "Felt it?" Returns 1 felt, 0 not felt, -1 stop.
int askFelt() {
  int sel = 0;
  uint32_t nextDraw = 0;
  swallowButton();
  takeRemote();
  Link.println("@ask felt");
  while (true) {
    background();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (rk == RK_STOP) return -1;                 // stop from the app (Q)
    if (rk == RK_YES) return 1;
    if (rk == RK_NO) return 0;
    if (ev == BTN_SHORT) sel = 1 - sel;
    if (ev == BTN_MEDIUM || ev == BTN_LONG) { swallowButton(); return sel == 0 ? 1 : 0; }  // any hold = select
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print("Felt it?");
      const char *opt[2] = {"Yes, felt it", "No, not felt"};
      oled.setTextSize(1);
      for (int i = 0; i < 2; i++) {
        int y = 37 + i * 9;
        bool on = (i == sel);
        if (on) oled.fillRect(0, y - 1, 128, 9, SSD1306_WHITE);
        oled.setTextColor(on ? SSD1306_BLACK : SSD1306_WHITE);
        oled.setCursor(4, y); oled.print(opt[i]);
      }
      oled.setTextColor(SSD1306_WHITE);
      oled.setCursor(2, 56); oled.print("click:switch hold:ok");
      oled.display();
    }
  }
}

// One spot: press until the target is reached, flash, ask. Returns 1 felt,
// 0 not felt, 2 skipped, -1 stop.
int runSpot(int f, int l, int spot, int n, int total) {
  float target = TARGETS_GF[f];
  float td = mvForGf(target);
  if (isnan(td)) td = 0.17f;
  // The spring head sets the force, so the reading is the force. Reached = 95
  // percent of the calibrated value for this load, but never closer than 4 noise sd
  // to zero (below that, noise alone would trigger it). "Lifted" = under half the
  // load or 2 sd. The gap between the two (hysteresis) stops chatter on the line.
  float guard = noiseGuardMv();
  float trig = fmaxf(0.95f * td, guard), rel = fmaxf(0.5f * td, 0.5f * guard);
  int dir = calDirection(); if (dir == 0) dir = 1;
  bool armed = false;
  int score = 0, calm = 0;
  uint32_t seenSeq = sampleSeq, nextDraw = 0;
  swallowButton();
  takeRemote();
  Link.printf("@step f=%d l=%d s=%d n=%d of=%d\n", f, l, spot, n, total);
  float gfAtHit = 0;
  while (true) {
    background();
    Reading r = readNow();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (ev == BTN_LONG || rk == RK_STOP) return -1;
    if (ev == BTN_MEDIUM || rk == RK_NEXT) return 2;
    bool ok = r.head == HEAD_PRESSURE && !isnan(r.gf);
    if (seenSeq != sampleSeq) {           // once per new filtered sample (100 Hz)
      seenSeq = sampleSeq;
      float x = (filtMv - tareMv) * dir;
      if (!armed) {                                  // armed = lifted for 150 ms
        if (ok && x < rel) { if (++calm >= 15) armed = true; } else calm = 0;
      } else {                                       // leaky count: a noise dip slows it, does not reset it
        if (x >= trig) score++;
        else if (x >= rel) score = score > 0 ? score - 1 : 0;
        else score = 0;
        if (score >= 15) { gfAtHit = ok ? r.gf : 0; break; }   // about 150 ms over the line
      }
    }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(1);
      oled.setCursor(2, UI_TOP + 1); oled.printf("%s spot %d/4", LEG_NAME[l], spot);
      char pr[12]; snprintf(pr, sizeof(pr), "%d/%d", n, total);
      rightStr(UI_TOP + 1, pr);
      oled.setCursor(2, 27); oled.printf("%s %s", FIL_GRAMS[f], FIL_COLOR[f]);
      oled.setTextSize(2);
      oled.setCursor(2, 36);
      if (!ok) oled.print("--");
      else if (r.over) oled.print("OVER");            // past the top of the calibration table
      else oled.print(max(r.gf, 0.0f), r.gf < 10 ? 1 : 0);
      oled.setTextSize(1);
      if (!armed) rightStr(40, "lift off");
      else { char t[12]; snprintf(t, sizeof(t), "to %.0f gf", target); rightStr(40, t); }
      drawGauge(54, ok ? r.gf : 0, target);
      oled.display();
    }
  }
  Link.printf("@reached f=%d l=%d s=%d gf=%.2f\n", f, l, spot, gfAtHit);
  flashReached(gfAtHit);
  int v = askFelt();
  if (v >= 0) Link.printf("@result f=%d l=%d s=%d v=%d gf=%.2f\n", f, l, spot, v, gfAtHit);
  return v;
}

// Between spots: wait until the tip is lifted (reading back near zero), then
// re-zero for 2 s so the next spot starts from zero. A click skips the wait; it
// also gives up after 8 s (autoZero still refuses a pressed tip). false = stop.
bool zeroBetweenSpots() {
  Link.println("@zero");
  swallowButton();
  takeRemote();
  uint32_t t0 = millis(), calmAt = 0, nextDraw = 0;
  while (millis() - t0 < 8000) {
    background();
    Reading r = readNow();
    BtnEvent ev = pollButton();
    int rk = takeRemote();
    if (ev == BTN_LONG || rk == RK_STOP) return false;
    if (ev == BTN_SHORT || ev == BTN_MEDIUM || rk == RK_NEXT) break;
    if (fabsf(r.dmv) < 0.15f) {
      if (!calmAt) calmAt = millis();
      if (millis() - calmAt > 300) break;
    } else {
      calmAt = 0;
    }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print("LIFT OFF");
      oled.setTextSize(1);
      oled.setCursor(2, 37); oled.print("then zeroing 2 s");
      oled.setCursor(2, 56); oled.print("click:skip wait");
      oled.display();
    }
  }
  swallowButton();
  autoZero();
  return true;
}

void runTest() {
  if (cal.n == 0 || calDirection() == 0) {
    showText("NOT CALIBRATED", "starting guided", "calibration", 1800);
    runGuidedCal();
    swallowButton();
    if (cal.n == 0 || calDirection() == 0) return;
  }
  showText("KEEP TIP FREE", "zeroing the force", "", 800);
  autoZero();
  uint8_t legs = cfgLegs, fil = cfgFil;
  int total = bits(legs) * bits(fil) * 4, n = 0;
  int felt = 0, notFelt = 0, skipped = 0;
  bool stopped = false;
  setState("test");
  Link.printf("@start legs=%d fil=%d of=%d\n", legs, fil, total);
  for (int f = 0; f < 3 && !stopped; f++) {
    if (!(fil & (1 << f))) continue;
    Link.printf("@switch fil=%d\n", f);
    // If noise is bigger than this load's signal, the spot triggers at the noise
    // floor instead (a slightly firmer touch). Say so once, on the serial line and the screen.
    float flF = floorGf();
    Link.printf("# fil %d: reached at %.1f gf (noise floor %.1f gf)\n", f, fmaxf(0.95f * TARGETS_GF[f], flF), flF);
    if (flF > TARGETS_GF[f]) {
      char a[24], b[24];
      snprintf(a, sizeof(a), "%s: sensor floor", FIL_GRAMS[f]);
      snprintf(b, sizeof(b), "reads from %.0f gf", flF);
      showText("NOTE", a, b, 1500);
    }
    char l2[24], l3[24];
    snprintf(l2, sizeof(l2), "%s filament", FIL_COLOR[f]);
    snprintf(l3, sizeof(l3), "start: %s foot", (legs & 1) ? LEG_NAME[0] : LEG_NAME[1]);
    if (!waitClick(FIL_GRAMS[f], l2, l3)) { stopped = true; break; }
    bool firstLeg = true;
    for (int l = 0; l < 2 && !stopped; l++) {
      if (!(legs & (1 << l))) continue;
      if (!firstLeg) {
        Link.printf("@switch leg=%d\n", l);
        snprintf(l2, sizeof(l2), "switch to the");
        snprintf(l3, sizeof(l3), "%s foot", LEG_NAME[l]);
        char t[12]; snprintf(t, sizeof(t), "%s FOOT", LEG_NAME[l]);
        if (!waitClick(t, l2, l3)) { stopped = true; break; }
      }
      firstLeg = false;
      for (int spot = 1; spot <= 4; spot++) {
        n++;
        int v = runSpot(f, l, spot, n, total);
        if (v < 0) { stopped = true; break; }
        if (v == 1) felt++; else if (v == 0) notFelt++; else { skipped++; Link.printf("@result f=%d l=%d s=%d v=2 gf=0\n", f, l, spot); }
        if (n < total && !zeroBetweenSpots()) { stopped = true; break; }  // zero before the next spot
      }
    }
  }
  if (stopped) {
    Link.println("@stop");
    setState("home");
    showText("STOPPED", "test ended early", "", 1500);
    autoZero();
    return;
  }
  Link.printf("@done felt=%d not=%d skip=%d of=%d\n", felt, notFelt, skipped, total);
  char l2[24], l3[24];
  snprintf(l2, sizeof(l2), "felt %d of %d", felt, total);
  snprintf(l3, sizeof(l3), "not felt %d  skip %d", notFelt, skipped);
  setState("home");
  waitClick("DONE", l2, l3, "click: home");
  autoZero();
}

// ---------------------------------------------------------------- live view
void runLive() {
  swallowButton();
  uint32_t nextDraw = 0;
  while (true) {
    background();
    if (pollButton() != BTN_NONE) { swallowButton(); return; }
    if ((int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      drawHome(readNow());
    }
  }
}

// -------------------------------------------------------------------- menus
constexpr int N_MENU = 14;
const char *MENU_ITEMS[N_MENU] = {"Feet", "1 g green", "10 g blue", "75 g red", "Calibrate", "Live reading",
                                  "Zero (tare)", "Noise test", "SD logging", "Show points", "Clear points", "Bluetooth", "Connection", "Back"};

const char *legsText() { return cfgLegs == 3 ? "both" : cfgLegs == 1 ? "right" : "left"; }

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
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(2); oled.setCursor(2, UI_TOP + 2); oled.print("CLEAR ALL?");
      oled.setTextSize(1);
      oled.setCursor(2, 38); oled.print("Points are removed");
      oled.setCursor(2, 47); oled.print("until you save");
      oled.setCursor(2, 56); oled.print("hold1s:clear click:no");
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
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(1);
      oled.setCursor(2, UI_TOP + 1); oled.printf("POINTS %d", cal.n);
      if (cal.n == 0) { oled.setCursor(2, 30); oled.print("none yet"); }
      for (int i = 0; i < cal.n && i < 4; i++) {
        oled.setCursor(2, 26 + i * 9);
        oled.printf("%5.1f gf %+7.2f mV", cal.gf[i], cal.dmv[i]);
      }
      oled.setCursor(2, 56); oled.print("click: back");
      oled.display();
    }
  }
}

// Who is connected: the app's name and its address. Hold to disconnect it.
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
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(1);
      oled.setCursor(2, UI_TOP + 1); oled.print("This: SoleSense");
      oled.setCursor(2, UI_TOP + 11);
      if (!bleOn) oled.print("Bluetooth is off");
      else if (!bleConnected) oled.print("Nobody connected");
      else { oled.print(peerName[0] ? peerName : "App connected"); }
      if (bleOn && bleConnected) { oled.setCursor(2, UI_TOP + 21); oled.print(peerMac); }
      oled.setCursor(2, 56); oled.print(bleConnected ? "click:back hold:drop" : "click: back");
      oled.display();
    }
  }
}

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
        case 4: setState("cal"); runGuidedCal(); setState("settings"); break;
        case 5: runLive(); break;
        case 6: doTare(); break;
        case 7: {
          Stats s = averageFor(5000, "NOISE");
          bool o;
          float g1 = forceFromDelta(s.mean - tareMv, &o), g2 = forceFromDelta(s.mean - tareMv + s.sd, &o);
          char l2[24], l3[24];
          snprintf(l2, sizeof(l2), "sd %.2f mV", s.sd);
          if (!isnan(g1)) snprintf(l3, sizeof(l3), "about %.2f gf", fabsf(g2 - g1)); else snprintf(l3, sizeof(l3), "p-p %.1f mV", s.maxv - s.minv);
          showText("NOISE", l2, l3, 3500);
          break;
        }
        case 8: logging ? stopLog() : startLog(); break;
        case 9: showPoints(); break;
        case 10: if (confirmClear()) { cal.n = 0; Link.println("# table cleared (save from Calibrate to keep)"); } break;
        case 11: setBle(!bleOn); break;
        case 12:
          showConnection();
          break;
        case 13: swallowButton(); setState("home"); return;
      }
      swallowButton();
      continue;
    }
    if (haveOled && (int32_t)(millis() - nextDraw) >= 0) {
      nextDraw = millis() + DISPLAY_MS;
      oled.clearDisplay();
      oled.setTextColor(SSD1306_WHITE);
      int top = constrain(sel - 1, 0, N_MENU - 4);
      for (int row = 0; row < 4; row++) {
        int i = top + row, y = UI_TOP + 2 + row * 9;
        bool on = (i == sel);
        if (on) oled.fillRect(0, y - 1, 128, 9, SSD1306_WHITE);
        oled.setTextColor(on ? SSD1306_BLACK : SSD1306_WHITE);
        oled.setTextSize(1);
        oled.setCursor(4, y);
        oled.print(MENU_ITEMS[i]);
        if (i == 0) rightStr(y, legsText());
        else if (i >= 1 && i <= 3) rightStr(y, (cfgFil >> (i - 1)) & 1 ? "on" : "off");
        else if (i == 8) rightStr(y, logging ? "ON" : "off");
        else if (i == 11) rightStr(y, bleOn ? (bleConnected ? "on, linked" : "on") : "off");
      }
      oled.setTextColor(SSD1306_WHITE);
      oled.setTextSize(1);
      oled.setCursor(2, 56); oled.print("click:next hold1s:ok");
      oled.display();
    }
  }
}

// Home: Start test / Settings. The last line shows what will be tested.
void drawHomeMenu(int sel) {
  if (!haveOled) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(2, UI_TOP + 1); oled.print("SoleSense");
  rightStr(UI_TOP + 1, !bleOn ? "BT off" : bleConnected ? "BT" : "");
  const char *item[2] = {"Start test", "Settings"};
  for (int i = 0; i < 2; i++) {
    int y = 28 + i * 11;
    bool on = (i == sel);
    if (on) oled.fillRect(0, y - 2, 128, 11, SSD1306_WHITE);
    oled.setTextColor(on ? SSD1306_BLACK : SSD1306_WHITE);
    oled.setCursor(6, y); oled.print(item[i]);
    if (i == 0) rightStr(y, "pressure");
  }
  oled.setTextColor(SSD1306_WHITE);
  oled.setCursor(2, 54);
  if (cal.n == 0) {
    oled.print("NOT CALIBRATED");
  } else if (calDirection() == 0) {
    char b[28]; snprintf(b, sizeof(b), "CAL ORDER? %d pts", cal.n); oled.print(b);
  } else {
    char b[28], f[12] = "";
    if (cfgFil & 1) strcat(f, "1");
    if (cfgFil & 2) strcat(f, f[0] ? "/10" : "10");
    if (cfgFil & 4) strcat(f, f[0] ? "/75" : "75");
    snprintf(b, sizeof(b), "%s  %s g", cfgLegs == 3 ? "R+L" : cfgLegs == 1 ? "R" : "L", f);
    oled.print(b);
  }
  oled.display();
}

// -------------------------------------------------------------------- main
void setup() {
  pinMode(PIN_MOTOR_GATE, OUTPUT);
  digitalWrite(PIN_MOTOR_GATE, LOW);  // keep the motor off while sensing
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_HALL, INPUT);
  analogReadResolution(12);           // default 11 dB attenuation: ~0.15-2.45 V usable

  Serial.begin(115200);
  delay(200);
  Link.println("\n# SoleSense pressure-head firmware v0.4");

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

  // Welcome animation. The sensor settles while it plays.
  uint32_t t0 = millis(), nextFrame = t0;
  while (!CAL_FIRST_MODE && millis() - t0 < 3100) {
    uint32_t now = millis();
    if ((int32_t)(now - nextFrame) >= 0) { nextFrame = now + 30; drawSplash(now - t0); updateFilter(); }
  }
  for (int i = 0; i < 50; i++) { updateFilter(); delay(SAMPLE_MS); }

  Head h = detectHead(filtMv);
  Link.printf("# head: %s (%.0f mV)\n", headName(h), filtMv);
  // Boot tare under the logo: keep the tip unloaded at power-on.
  Stats s = averageFor(AVERAGE_MS, "ZERO", CAL_FIRST_MODE ? drawBusy : drawBootBar);
  tareMv = s.mean;
  noiseMv = fmaxf(s.sd, 0.01f);
  Link.printf("# tare %.2f mV (sd %.3f, p-p %.2f, %d samples)\n", s.mean, s.sd, s.maxv - s.minv, s.n);
  listCal();
  printHelp();
  swallowButton();
}

void loop() {
  static uint32_t nextDisplay = 0;
  static int sel = 0;
  static bool guidedDone = !CAL_FIRST_MODE;
  static bool announced = false;
  if (!guidedDone) { runGuidedCal(); guidedDone = true; swallowButton(); }
  background();
  if (!announced) { announced = true; sendCfg(); Link.println("@state home"); }

  BtnEvent ev = pollButton();
  if (ev == BTN_SHORT) sel = 1 - sel;
  else if (ev == BTN_MEDIUM || ev == BTN_LONG) {  // hold = select the highlighted item
    if (sel == 0) runTest(); else runMenu();
    swallowButton();
  }
  if (startReq) { startReq = false; showText("TEST START", bleConnected ? "from the app" : "", "", 700); runTest(); swallowButton(); }

  uint32_t now = millis();
  if ((int32_t)(now - nextDisplay) >= 0) {
    nextDisplay = now + DISPLAY_MS;
    drawHomeMenu(sel);
  }
}
