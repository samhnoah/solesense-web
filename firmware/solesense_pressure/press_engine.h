// SoleSense press engine (firmware v0.5): signal filter + spot detector.
//
// Plain C++ with no Arduino calls, so the exact same code runs on the ESP32 and
// in the host simulation (tools/engine_sim.cpp).
//
// How a spot works
//   ARMING  The tip must be free and still. After 0.3 s (the click's jolt) the
//           engine looks at the last 0.5 s:
//           when it is steady, that average becomes the zero for this spot and its
//           spread becomes the noise. If the hand never holds still, it uses the
//           steadiest 0.4 s it saw after 6 s, so the test never hangs.
//   READY   Waiting for the press. The zero is frozen, so the bar always follows
//           the press and can never "slide back" to zero while pressing.
//   REACHED The reading stayed at or above the trigger line for the dwell time.
//
// The trigger is only counted while the tip is pressed: when the reading drops
// back towards zero (released), the count resets. So a release, or the bounce of
// the magnet after a release, can never fire "reached".
#pragma once
#include <math.h>
#include <stdint.h>

// ------------------------------------------------------------------ filter
// One sample every 10 ms (100 Hz). Each sample is already the mean of many ADC
// reads. A median of 5 removes ADC spikes, even two close together (the ESP32's
// ADC spikes while the radio sends); a 10-sample (100 ms) moving
// average holds whole cycles of 10-50 Hz, so hand tremor (8-12 Hz) and mains hum
// (50 Hz) average out, for 50 ms of delay.
class SignalFilter {
 public:
  static const int N = 10;
  float update(float raw) {
    m_[mi_] = raw; mi_ = (mi_ + 1) % 5; if (mc_ < 5) mc_++;
    float med = raw;
    if (mc_ == 5) {
      float b[5]; for (int i = 0; i < 5; i++) b[i] = m_[i];
      for (int i = 1; i < 5; i++) { float k = b[i]; int j = i - 1; while (j >= 0 && b[j] > k) { b[j + 1] = b[j]; j--; } b[j + 1] = k; }
      med = b[2];
    }
    sum_ -= ring_[ri_];
    ring_[ri_] = med; sum_ += med;
    ri_ = (ri_ + 1) % N; if (rc_ < N) rc_++;
    if (rc_ < N) { float s = 0; for (int i = 0; i < rc_; i++) s += ring_[i]; value = s / rc_; }
    else value = sum_ / N;
    if (++fix_ >= 500) { fix_ = 0; double s = 0; for (int i = 0; i < N; i++) s += ring_[i]; sum_ = (float)s; }  // no float creep
    return value;
  }
  float value = NAN;
 private:
  float m_[5] = {0, 0, 0, 0, 0}; int mi_ = 0, mc_ = 0;
  float ring_[N] = {0}; float sum_ = 0; int ri_ = 0, rc_ = 0, fix_ = 0;
};

// ------------------------------------------------------------------ tuning
struct EngineTuning {
  float contactMinMv = 0.25f;   // smallest press ever accepted as contact (mV from zero)
  float contactSd = 5.0f;       // contact = this many noise sd above zero (if larger)
  float reachFrac = 0.90f;      // 10 g and 75 g: reached at 90 % of the calibrated value
  int dwellLight = 10;          // 1 g: samples over the line (100 ms)
  int dwellFirm = 15;           // 10 g, 75 g: samples over the line (150 ms)
  int dipsAllowed = 3;          // short dips below the line (< 40 ms) are forgiven while pressed
  float steadyMinMv = 0.15f;    // "still" = spread of the 0.4 s window under this...
  float steadyMaxMv = 1.00f;    // ...or 3 noise sd, capped here
  float noiseMinMv = 0.02f, noiseMaxMv = 0.60f;
  uint32_t armGiveUpMs = 6000;  // then use the steadiest window seen
};

// ------------------------------------------------------------------ detector
class PressEngine {
 public:
  enum Phase : uint8_t { ARMING, READY, REACHED };
  static const int W = 50;           // 0.5 s zero window
  static const int SETTLE = 30;      // ignore the first 0.3 s (the jolt of the button click)

  EngineTuning t;
  Phase phase = ARMING;
  float base = NAN;                  // zero for this spot (absolute mV)
  float noise = 0.10f;               // sd at rest (mV), updated at each zero
  float refNoise = 0.10f;            // long-run noise, sets how still "still" must be
  int dir = 1;                       // +1: mV rises with force (from the calibration)
  float contactMv = 0.3f, trigMv = 0.3f;
  float peakMv = 0;                  // largest press this spot (force direction)
  bool light = false;                // the 1 g filament: contact is the target
  uint32_t armedMs = 0;              // how long ARMING took

  // Start a spot. targetMv = calibrated mV change for the filament's load (> 0),
  // light = true for the 1 g filament.
  void beginSpot(float targetMv, bool isLight, int direction, uint32_t nowMs) {
    phase = ARMING; light = isLight; dir = direction >= 0 ? 1 : -1;
    target_ = targetMv; n_ = 0; wi_ = 0; above_ = 0; dips_ = 0; peakMv = 0; settle_ = 0;
    bestSd_ = 1e9f; bestMean_ = NAN; t0_ = nowMs;
  }

  // Feed one filtered sample (absolute mV). Returns the phase after it.
  Phase step(float mv, uint32_t nowMs) {
    if (phase == ARMING) { arm(mv, nowMs); return phase; }
    if (phase != READY) return phase;
    float x = (mv - base) * dir;
    if (x > peakMv) peakMv = x;
    if (x >= trigMv) {
      above_++; dips_ = 0;
      if (above_ >= (light ? t.dwellLight : t.dwellFirm)) phase = REACHED;
    } else if (above_ > 0 && x >= 0.5f * contactMv && dips_ < t.dipsAllowed) {
      dips_++;                         // still pressed: forgive a short dip
    } else {
      above_ = 0; dips_ = 0;           // released or never reached: start again
    }
    return phase;
  }

  // Signed mV from this spot's zero (for the screen and the stream).
  float delta(float mv) const { return isnan(base) ? NAN : mv - base; }
  bool pressed(float mv) const { return phase != ARMING && (mv - base) * dir >= contactMv; }

  // Settle the zero outside a spot (power-on, Zero menu): same rule, blocking caller feeds samples.
  void seedNoise(float sd) { refNoise = noise = clampf(sd, t.noiseMinMv, t.noiseMaxMv); }

 private:
  float win_[W]; int wi_ = 0, n_ = 0;
  float target_ = 0.17f;
  int above_ = 0, dips_ = 0, settle_ = 0;
  float bestSd_ = 1e9f, bestMean_ = NAN;
  uint32_t t0_ = 0;

  static float clampf(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }

  void arm(float mv, uint32_t nowMs) {
    if (settle_ < SETTLE) { settle_++; return; }
    win_[wi_] = mv; wi_ = (wi_ + 1) % W; if (n_ < W) n_++;
    if (n_ < W) return;
    double s = 0, s2 = 0;
    for (int i = 0; i < W; i++) { s += win_[i]; s2 += (double)win_[i] * win_[i]; }
    float mean = (float)(s / W);
    float sd = (float)sqrt(fmax(0.0, s2 / W - (s / W) * (s / W)));
    if (sd < bestSd_) { bestSd_ = sd; bestMean_ = mean; }
    float still = clampf(3.0f * refNoise, t.steadyMinMv, t.steadyMaxMv);
    // Steady, and not held on a load: a press would sit well above the old zero.
    bool nearOld = isnan(base) || (mean - base) * dir < 10.0f * contactMv;
    bool done = sd <= still && nearOld;
    if (!done && nowMs - t0_ >= t.armGiveUpMs) { mean = bestMean_; sd = bestSd_; done = true; }
    if (!done) return;
    base = mean;
    noise = clampf(sd, t.noiseMinMv, t.noiseMaxMv);
    refNoise = clampf(0.7f * refNoise + 0.3f * noise, t.noiseMinMv, t.noiseMaxMv);
    contactMv = fmaxf(t.contactMinMv, t.contactSd * fmaxf(noise, refNoise));
    trigMv = light ? contactMv : fmaxf(t.reachFrac * target_, contactMv);
    armedMs = nowMs - t0_;
    above_ = 0; dips_ = 0;
    phase = READY;
  }
};
