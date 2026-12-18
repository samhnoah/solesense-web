// Host simulation of the SoleSense v0.5 press engine (firmware/solesense_pressure/press_engine.h).
// Build: g++ -O2 -std=c++17 -I firmware/solesense_pressure tools/engine_sim.cpp -o /tmp/engine_sim && /tmp/engine_sim
//
// Model of the pressure head (one sample = mean of 64 ADC reads, 100 Hz):
//   signal = zero + drift + S * force + tremor + mains hum + white noise + rare ADC spikes
//   S = true sensitivity (mV per gf). Presses ramp up, hold, release fast; after a
//   release the magnet carriage bounces (damped 25 Hz, 25 % of the press).
#include <cmath>
#include <cstdio>
#include <random>
#include <vector>
#include <algorithm>
#include "press_engine.h"

struct World {
  double S;          // true mV per gf
  double sd;         // white noise per sample, mV
  double mains = 0.3, drift = 0.5 / 60.0;  // mV, mV per s
  std::mt19937 rng;
  double t = 0, zero = 1650, driftSign = 1, tremorHz = 10, bounceAmp = 0, bounceT = 99, joltT = 99, jolt = 0;
  explicit World(double S_, double sd_, unsigned seed) : S(S_), sd(sd_), rng(seed) {
    std::uniform_real_distribution<double> u(0, 1);
    driftSign = u(rng) < 0.5 ? -1 : 1; tremorHz = 8 + 4 * u(rng);
  }
  double sample(double force) {
    std::normal_distribution<double> n(0, sd);
    std::uniform_real_distribution<double> u(0, 1);
    t += 0.01; bounceT += 0.01; joltT += 0.01;
    double trem = (0.3 + 0.1 * force) * sin(2 * M_PI * tremorHz * t);       // hand tremor, gf
    double bounce = bounceAmp * exp(-bounceT / 0.04) * -cos(2 * M_PI * 25 * bounceT);
    double f = force + trem + bounce;
    double v = zero + driftSign * drift * t + S * f;
    v += mains * sin(2 * M_PI * 50 * (t + 0.004 * u(rng)));
    v += n(rng);
    v += jolt * exp(-joltT / 0.08) * sin(2 * M_PI * 15 * joltT);           // button-click jolt
    if (u(rng) < 0.01) v += (u(rng) < 0.5 ? -1 : 1) * 5.0;                  // ADC spike
    return v;
  }
  void release(double peak) { bounceAmp = 0.25 * peak; bounceT = 0; }
};

struct Table { double mv[3]; };            // calibrated mV at 1, 10, 75 gf
const double TARGET[3] = {1, 10, 75};

double gfFrom(const Table &tb, double x) {  // piecewise linear, like the firmware
  double px = 0, pg = 0;
  x = fabs(x);
  for (int i = 0; i < 3; i++) { if (x <= tb.mv[i]) return pg + (x - px) * (TARGET[i] - pg) / (tb.mv[i] - px); px = tb.mv[i]; pg = TARGET[i]; }
  return 75;
}

struct Stats { int rest = 0, restTrig = 0, presses = 0, hits = 0, under = 0, underTrig = 0, afterRelease = 0; std::vector<double> delay, gfAt; };

// One spot. kind 0 = rest only (10 s hand-held), 1 = proper press, 2 = under-press (70 %).
void spot(World &w, SignalFilter &flt, PressEngine &eng, const Table &tb, int f, int kind, Stats &st, std::mt19937 &rng) {
  std::uniform_real_distribution<double> u(0, 1);
  uint32_t ms = (uint32_t)(w.t * 1000);
  w.joltT = 0; w.jolt = 1.5;                                  // the click that started the spot
  eng.beginSpot(fabs(tb.mv[f]), f == 0, w.S < 0 ? -1 : 1, ms);
  auto feed = [&](double force) {
    double v = flt.update(w.sample(force));
    ms = (uint32_t)(w.t * 1000);
    return eng.step(v, ms);
  };
  // lift off and settle
  int guard = 0;
  while (eng.phase == PressEngine::ARMING && guard++ < 1000) feed(0);
  if (kind == 0) {
    st.rest++;
    for (int i = 0; i < 1000; i++) if (feed(0) == PressEngine::REACHED) { st.restTrig++; break; }
    return;
  }
  double idle = 0.3 + 1.0 * u(rng), ramp = 0.3 + 0.7 * u(rng), hold = 0.8 + 0.7 * u(rng);
  double peak = TARGET[f] * (kind == 1 ? 1.0 + 0.4 * u(rng) : 0.7);
  if (f == 0 && kind == 1) peak = 1.0 + 4.0 * u(rng);       // 1 g: any light press, 1 to 5 gf
  if (kind == 1) st.presses++; else st.under++;
  double crossed = -1; bool hit = false;
  double T = 0;
  for (; T < idle + ramp + hold; T += 0.01) {
    double force = T < idle ? 0 : T < idle + ramp ? peak * (T - idle) / ramp : peak;
    if (crossed < 0 && force >= 0.9 * TARGET[f]) crossed = T;
    if (feed(force) == PressEngine::REACHED) { hit = true; break; }
  }
  if (!hit) {                                                  // release + bounce, keep watching 0.6 s
    w.release(peak);
    for (int i = 0; i < 60; i++) if (feed(0) == PressEngine::REACHED) { st.afterRelease++; hit = false; break; }
  }
  if (kind == 1 && hit) { st.hits++; if (crossed >= 0) st.delay.push_back(T - crossed); st.gfAt.push_back(gfFrom(tb, (flt.value - eng.base))); }
  if (kind == 2 && hit) st.underTrig++;
  // finish: lift off
  w.release(peak);
  for (int i = 0; i < 30; i++) feed(0);
}

int main() {
  struct Case { const char *name; double S, sd; bool factory; };
  Case cases[] = {
    {"true calibration, quiet ADC   ", 1.5, 0.15, false},
    {"true calibration, noisy ADC   ", 1.5, 0.40, false},
    {"weak sensor 0.5 mV/gf, noisy  ", 0.5, 0.40, false},
    {"reversed magnet (mV falls)    ", -1.5, 0.40, false},
    {"reference table, real sensor  ", 1.5, 0.15, true},
  };
  printf("%-31s %-5s %-14s %-12s %-14s %-12s %-10s %s\n", "case", "fil", "rest triggers", "hits", "under-press", "after-rel.", "delay ms", "gf at hit (median)");
  for (auto &c : cases) {
    Table tb;
    if (c.factory) { tb.mv[0] = 0.01; tb.mv[1] = 0.17; tb.mv[2] = 1.08; }
    else for (int i = 0; i < 3; i++) tb.mv[i] = fabs(c.S) * TARGET[i];
    for (int f = 0; f < 3; f++) {
      Stats st;
      for (int seed = 0; seed < 30; seed++) {
        World w(c.S, c.sd, 1000 + seed * 7 + f);
        std::mt19937 rng(seed);
        SignalFilter flt; PressEngine eng;
        for (int i = 0; i < 200; i++) flt.update(w.sample(0));  // power-on settle
        eng.seedNoise(0.1f);
        for (int k = 0; k < 4; k++) spot(w, flt, eng, tb, f, 0, st, rng);
        for (int k = 0; k < 8; k++) spot(w, flt, eng, tb, f, 1, st, rng);
        for (int k = 0; k < 4; k++) if (f) spot(w, flt, eng, tb, f, 2, st, rng);
      }
      std::sort(st.delay.begin(), st.delay.end()); std::sort(st.gfAt.begin(), st.gfAt.end());
      double md = st.delay.empty() ? NAN : st.delay[st.delay.size() / 2] * 1000;
      double mg = st.gfAt.empty() ? NAN : st.gfAt[st.gfAt.size() / 2];
      char under[24]; if (f) snprintf(under, sizeof under, "%d/%d", st.underTrig, st.under); else snprintf(under, sizeof under, "-");
      printf("%-31s %-5.0f %4d/%-9d %4d/%-7d %-14s %-12d %-10.0f %.1f\n", c.name, TARGET[f], st.restTrig, st.rest, st.hits, st.presses, under, st.afterRelease, md, mg);
    }
  }
  return 0;
}
