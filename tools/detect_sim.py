"""Host simulation of SoleSense spot detection: v0.4.5 (current) vs v0.4.6 (new).

Signal model, 100 Hz filter updates (one update = mean of N ADC reads):
  * ADC white noise per filtered sample (sigma levels tried: low / medium / high)
  * 50 Hz mains pickup, read as a short snapshot with timing jitter (aliases to a slow wobble)
  * hand tremor 8-12 Hz, always a little, more while pressing
  * thermal drift of the Hall zero (hand warmth): slow ramp, random sign
  * presses: ramp to the filament's buckling force in 0.3-0.6 s, hold 1 s, lift
Calibration (gf -> mV from tare): 1 -> 0.01, 10 -> 0.17, 75 -> 1.08 (piecewise linear).
"""
import math, random

FS = 100
CAL = [(0.0, 0.0), (1.0, 0.01), (10.0, 0.17), (75.0, 1.08)]
TARGETS = [1.0, 10.0, 75.0]


def gf_to_mv(g):
    for (g0, m0), (g1, m1) in zip(CAL, CAL[1:]):
        if g <= g1:
            return m0 + (g - g0) * (m1 - m0) / (g1 - g0)
    g0, m0 = CAL[-2]; g1, m1 = CAL[-1]
    return m1 + (g - g1) * (m1 - m0) / (g1 - g0)


def mv_to_gf(d):
    if d <= 0:
        return d / CAL[1][1] * CAL[1][0]           # firmware extrapolates the first segment below zero
    for (g0, m0), (g1, m1) in zip(CAL, CAL[1:]):
        if d <= m1:
            return g0 + (d - m0) * (g1 - g0) / (m1 - m0)
    return CAL[-1][0]


class Signal:
    def __init__(self, sigma, rng, mains=0.15, tremor_gf=1.5, drift_mv_per_min=0.6):
        self.sigma, self.rng, self.mains = sigma, rng, mains
        self.tremor_gf, self.t = tremor_gf, 0.0
        self.drift = drift_mv_per_min / 60.0 * rng.choice([-1, 1])
        self.tf = rng.uniform(8, 12)
        self.zero = 1650.0

    def sample(self, force_gf):
        self.t += 1.0 / FS
        jitter = self.rng.uniform(0, 0.004)        # OLED/BLE blocking shifts sample times
        trem = self.tremor_gf * (1 + force_gf / 10) * math.sin(2 * math.pi * self.tf * self.t)
        g = max(0.0, force_gf + trem) if force_gf > 0 else trem * 0.3
        v = self.zero + self.drift * self.t + gf_to_mv(max(g, 0)) if g >= 0 else self.zero + self.drift * self.t + g * 0.01
        v += self.mains * math.sin(2 * math.pi * 50 * (self.t + jitter))
        v += self.rng.gauss(0, self.sigma)
        return v


# ----------------------------------------------------------------- v0.4.5 (current)
class Old:
    def __init__(self):
        self.f = self.s = None

    def zero(self, xs):
        self.tare = sum(xs) / len(xs)

    def push(self, mv):
        self.f = mv if self.f is None else self.f + 0.2 * (mv - self.f)
        self.s = mv if self.s is None else self.s + 0.04 * (mv - self.s)

    def spot(self, target):
        self.armed, self.calm, self.reach = False, None, None

    def step(self, t, target):
        sg = mv_to_gf(self.s - self.tare)
        if not self.armed:
            if sg < target * 0.5:
                self.calm = self.calm if self.calm is not None else t
                if t - self.calm > 0.3: self.armed = True
            else: self.calm = None
        if self.armed and sg >= target * 0.95:
            self.reach = self.reach if self.reach is not None else t
            if t - self.reach > 0.4: return True
        else: self.reach = None
        return False

    def autozero(self, xs):
        m = sum(xs) / len(xs)
        if abs(m - self.tare) <= 0.5: self.tare = m


# ----------------------------------------------------------------- v0.4.6 (new)
def D_td(t): return gf_to_mv(t)


class New:
    """10-sample (100 ms) trimmed moving average: nulls 10/20/.../50 Hz, so tremor and mains cancel.
    Noise-aware thresholds measured at every zero; baseline follows slow drift while the tip is free;
    hysteresis between 'released' and 'reached'."""
    N = 10
    track_td = 0.17   # band uses the current filament; set per spot

    def __init__(self):
        self.buf = []
        self.x = None
        self.noise = 0.05

    def push(self, mv):
        self.buf.append(mv)
        if len(self.buf) > self.N: self.buf.pop(0)
        b = sorted(self.buf)
        core = b[1:-1] if len(b) >= 4 else b
        self.x = sum(core) / len(core)
        # whole test: while the tip is free, the zero follows slow drift (tau about 1 s)
        if hasattr(self, "base"):
            band = max(0.4 * self.track_td, 2.5 * self.noise)
            d = self.x - self.base
            if abs(d) < band: self.base += 0.01 * d

    def zero(self, xs):
        m = sum(xs) / len(xs)
        sd = math.sqrt(max(0, sum((v - m) ** 2 for v in xs) / len(xs)))
        self.base, self.noise = m, max(sd, 0.01)
        self.slope, self.frozen = 0.0, 0

    def autozero(self, xs):
        m = sum(xs) / len(xs)
        sd = math.sqrt(max(0, sum((v - m) ** 2 for v in xs) / len(xs)))
        steady = sd <= max(2 * self.noise, 0.03)
        if abs(m - self.base) <= 0.5 or steady:
            self.base, self.noise = m, max(sd, 0.01)

    locked = None
    def manual(self, target):
        """Filament force too small for the sensor: decided once per test (at the first spot after
        the start zero) and kept, so the mode never flips mid-test. Auto needs 4 sd <= 0.6 x target."""
        if self.locked is None: self.locked = {}
        if target not in self.locked:
            self.locked[target] = 4.0 * self.noise > 0.6 * gf_to_mv(target)
        return self.locked[target]

    def thresholds(self, target):
        td = gf_to_mv(target)
        trig = max(0.85 * td, 4.0 * self.noise)
        rel = max(0.4 * td, 2.5 * self.noise)
        return trig, rel

    def spot(self, target):
        self.armed, self.calm, self.score = False, None, 0

    def step(self, t, target):
        trig, rel = self.thresholds(target)
        self.track_td = D_td(target)
        d = self.x - self.base
        if self.manual(target):
            return "manual"
        if not self.armed:
            if d < rel:
                self.calm = self.calm if self.calm is not None else t
                if t - self.calm > 0.15: self.armed = True
            else: self.calm = None
            return False
        if d >= trig: self.score += 1                 # leaky dwell: dips from noise slow it, not reset it
        elif d >= rel: self.score = max(0, self.score - 1)
        else: self.score = 0
        return self.score >= 15                      # about 150 ms above the line

    def floor_gf(self):
        return mv_to_gf(4.0 * self.noise)


def run(alg_cls, sigma, seed, mode):
    """mode 'rest': 40 s per filament with no press (false triggers).
       mode 'press': 12 spots per filament with presses (hits, misses, delays)."""
    rng = random.Random(seed)
    sig = Signal(sigma, rng)
    alg = alg_cls()
    t = 0.0
    # boot zero 2 s
    xs = []
    for _ in range(2 * FS):
        alg.push(sig.sample(0)); xs.append(alg.x if isinstance(alg, New) else alg.f); t += 1 / FS
    alg.zero(xs)
    out = {"false": 0, "hit": 0, "miss": 0, "delays": [], "early": 0, "manual": 0}
    for target in TARGETS:
        spots = 4 if mode == "rest" else 12
        for k in range(spots):
            alg.spot(target)
            if mode == "rest":
                for _ in range(10 * FS):
                    alg.push(sig.sample(0)); t += 1 / FS
                    r = alg.step(t, target)
                    if r == "manual": out["manual"] += 1; break
                    if r: out["false"] += 1; break
            else:
                idle = rng.uniform(0.5, 2.0)
                ramp = rng.uniform(0.3, 0.6)
                reached_at, got = None, False
                tt = 0.0
                while tt < idle + ramp + 1.5:
                    if tt < idle: g = 0.0
                    elif tt < idle + ramp: g = target * (tt - idle) / ramp
                    else: g = target * rng.uniform(1.0, 1.08)   # filament buckles at about its rating
                    if reached_at is None and g >= target * 0.95: reached_at = tt
                    alg.push(sig.sample(g)); t += 1 / FS; tt += 1 / FS
                    r = alg.step(t, target)
                    if r == "manual":
                        got = True; out["manual"] += 1; break
                    if r:
                        got = True
                        if tt < idle: out["early"] += 1
                        else: out["hit"] += 1; out["delays"].append(tt - (reached_at if reached_at is not None else tt))
                        break
                if not got: out["miss"] += 1
                for _ in range(int(0.5 * FS)):                  # lift off
                    alg.push(sig.sample(0)); t += 1 / FS
            # 2 s zero between spots (both versions do this since v0.4.4)
            xs = []
            for _ in range(2 * FS):
                alg.push(sig.sample(0)); xs.append(alg.x if isinstance(alg, New) else alg.f); t += 1 / FS
            alg.autozero(xs)
            # extra time passes (patient talk, answering) -> drift grows
            for _ in range(int(rng.uniform(2, 6) * FS)):
                alg.push(sig.sample(0)); t += 1 / FS
    return out, (alg.floor_gf() if isinstance(alg, New) else None)


def summary():
    rows = []
    for label, sigma in [("low noise", 0.03), ("medium noise", 0.1), ("high noise", 0.3)]:
        for name, cls in [("current 0.4.5", Old), ("new 0.4.6", New)]:
            tot = {"false": 0, "hit": 0, "miss": 0, "early": 0, "delays": [], "manual": 0}
            floors = []
            for seed in range(20):
                r, fl = run(cls, sigma, seed, "rest")
                tot["false"] += r["false"]
                r2, fl = run(cls, sigma, 1000 + seed, "press")
                for k in ("hit", "miss", "early", "manual"): tot[k] += r2[k]
                tot["delays"] += r2["delays"]
                if fl is not None: floors.append(fl)
            n_rest = 20 * 12
            n_press = 20 * 36
            dl = sorted(tot["delays"])
            med = dl[len(dl) // 2] if dl else float("nan")
            rows.append((label, name, tot["false"], n_rest, tot["hit"], tot["early"], tot["miss"], tot["manual"], n_press, med,
                         (sum(floors) / len(floors)) if floors else None))
    print(f"{'noise':13} {'version':14} {'self-trig at rest':>18} {'hit':>9} {'early':>6} {'missed':>7} {'click mode':>10} {'median delay':>13} {'floor gf':>9}")
    for l, n, f, nr, h, e, m, man, np_, med, fl in rows:
        print(f"{l:13} {n:14} {f:>8}/{nr:<9} {h:>4}/{np_:<4} {e:>6} {m:>7} {man:>10} {med*1000:>10.0f} ms {('%.1f' % fl) if fl else '-':>9}")


def per_filament():
    print("\nper filament, medium noise (hits / early / missed out of 240 presses; self-triggers out of 80 rest spots)")
    for name, cls in [("current 0.4.5", Old), ("new 0.4.6", New)]:
        for fi, target in enumerate(TARGETS):
            global TARGETS_SAVE
            hit = early = miss = false = man = 0
            for seed in range(20):
                saved = TARGETS[:]
                TARGETS[:] = [target]
                r, _ = run(cls, 0.1, seed, "rest"); false += r["false"]
                r2, _ = run(cls, 0.1, 1000 + seed, "press"); hit += r2["hit"]; early += r2["early"]; miss += r2["miss"]; man += r2.get("manual", 0)
                TARGETS[:] = saved
            print(f"  {name:14} {target:>4.0f} g: self-trig {false:>3}/80   hit {hit:>3}  early {early:>3}  missed {miss:>3}  click mode {man:>3}")


if __name__ == "__main__":
    summary()
    per_filament()
