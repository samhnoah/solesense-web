# Device protocol v2 (draft): what the apps need from the firmware

The SoleSense app (`app.html`) can control everything the device does. This
file lists the messages the ESP32 firmware has to support so that the app's
buttons work on a real device. Today the app runs against a simulator
(`src/app/device.ts`) that behaves as described here.

Protocol v1 (`BLE_PROTOCOL.md`) streams force only and stays supported, so
the website's 10 g demo keeps working.

## Today: USB serial to the bench firmware

The firmware in `sole-sense/firmware/solesense_pressure` talks over the
handle's heel USB-C port at 115200 baud. The app's device page connects to it
with the Web Serial API (Chrome and Edge on a computer; `src/app/serial.ts`):

- It reads the 20 Hz stream `dmV:<n>,gf:<n>`, or `dmV:<n>` alone before the
  device is calibrated, and treats `gf` as the live force.
- Lines starting with `#` are shown as device messages.
- It sends `t` (tare), `p <gf>` (add a calibration point), `l` (list points),
  `w` (save to flash), `s` (status) and `g` (start or stop SD logging).

Bluetooth and Wi-Fi below are still the plan for the next firmware.

## Transports

| Transport | Used by | Status |
| --- | --- | --- |
| Wi-Fi, device's own network | Phone app (iPhone and Android) | Planned, phase 3 |
| Bluetooth Low Energy (BLE) | Web app in Chrome or Edge | v1 force stream works; v2 commands planned |

**Wi-Fi:** the device starts an access point named `SoleSense-XXXX` (last four
characters of its serial) with a password printed on the handle. It serves a
WebSocket at `ws://192.168.4.1/ws`. Browsers block a secure (HTTPS) page from
opening an insecure local WebSocket, so only the installed phone app can use
this route. The web app on a computer uses Bluetooth.

**BLE:** same messages, as UTF-8 JSON, on two characteristics of the existing
service `7a0e0001-5c1b-4f6e-9d3a-50a1e5e25e00`:

| Characteristic | UUID | Direction |
| --- | --- | --- |
| Force (v1) | `7a0e0002-…` | device → app, notify, float32 gf |
| Command | `7a0e0003-…` | app → device, write |
| Event | `7a0e0004-…` | device → app, notify |

## Messages

Every message is one JSON object with a `t` (type) field. Commands may carry an
`id`; the device echoes it in its `ack`.

### App → device

| `t` | Fields | What the device does |
| --- | --- | --- |
| `status` | | Replies with a `status` event |
| `setTarget` | `gf`: 1, 10 or 75 | Sets the force the OLED and buzzer guide to; buzzes once when the press is in band |
| `vibrate` | `hz`: 128, `ms` | Runs the vibration head (rejects with `wrongHead` if the pressure head is fitted) |
| `stopVibrate` | | Stops vibration |
| `tare` | | Zeroes the force reading with nothing touching the tip |
| `calibrate` | `step`, `grams` | One step of the bench calibration with a known weight |
| `identify` | | Beeps and flashes the OLED for 3 s |
| `syncSd` | `since` (ISO time) | Streams `record` events for every test saved on the SD card after `since` |
| `setTime` | `iso` | Sets the device clock so SD records carry the right time |

### Device → app

| `t` | Fields |
| --- | --- |
| `force` | `gf` (number), at 20–50 Hz while the pressure head is fitted |
| `status` | `serial`, `firmware`, `battery` (0–100), `head` (`pressure` or `vibration`), `cassette` (`soft`, `standard`, `stiff`), `calibratedAt`, `sdRecords` |
| `head` | `head`: sent when a head is locked or removed |
| `button` | `name`: `felt` or `notFelt`, if the handle's buttons are used to answer |
| `record` | One test from the SD card, in the app's `TestRecord` shape (`src/app/store.ts`) |
| `ack` | `id`, `ok`, `error` (`wrongHead`, `notCalibrated`, `busy`, `unknown`) |

## Rules the app relies on

- A press counts once the force stays in the target band for 1 s. Bands:
  1 ± 0.3 gf, 10 ± 1.5 gf, 75 ± 7.5 gf (`src/app/rules.ts`, `BAND`).
- Force is calibrated and tared on the device, in gram-force.
- The device saves every completed test to the SD card even when no app is
  connected, so a test done offline can be synced later.

These numbers and message names are a proposal for the firmware team. Change
them here and in `src/app/device.ts` together.


## Bluetooth to the bench firmware (v0.3)

Same text protocol as USB, carried over the Nordic UART service
(service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`; write commands to `...0002...`, read notifications from `...0003...`).
Notifications are 20-byte pieces of a newline-terminated line; the app reassembles them (`src/app/ble.ts`).
Extra command: `P <gf>` records a calibration point, replacing an earlier one at that load. The app's
calibration page sends `x`, `t`, `P 1`, `P 10`, `P 75`, `w` and waits for the matching `# tare`, `# point` and `# saved` lines.

## The device test (firmware v0.4)

The device runs the whole test; the app follows it and can control it. Order:
filament (1 g green, 10 g blue, 75 g red) → foot (right, then left) → spots 1 to 4
(big toe, 1st, 3rd and 5th metatarsal head). Press until the target force is
reached: the screen flashes, then the device asks "Felt it?". The same flow works from
the app, so every choice made on one side shows on the other.

**App → device** (newline-terminated, case matters)

| Command | Meaning |
| --- | --- |
| `G` | Send `@cfg` and `@state` |
| `S <feet> <filaments>` | Set options. Feet bits: 1 right, 2 left, 3 both. Filament bits: 1 = 1 g, 2 = 10 g, 4 = 75 g. Saved on the device |
| `T` | Start the test (only from the home screen) |
| `Y` / `N` | Answer felt / not felt |
| `K` | Continue after a filament or foot switch; during a press it skips the spot |
| `Q` | Stop the test |

**Device → app** (lines starting `@`, `key=value` pairs; `f` 0..2 = 1, 10, 75 gf; `l` 0 right, 1 left; `s` spot 1..4)

| Line | When |
| --- | --- |
| `@cfg legs=3 fil=7` | Options changed (on the device or by `S`), and on `G` |
| `@state home\|settings\|test\|cal` | Which screen the device is on |
| `@start legs=3 fil=7 of=24` | Test started; `of` = number of spots |
| `@switch fil=1` / `@switch leg=1` | Waiting for a filament or foot switch; send `K` or click on the device |
| `@step f=0 l=0 s=1 n=1 of=24` | A spot is now being tested |
| `@reached f l s gf=1.97` | Target force reached (the screen flashes; the app beeps) |
| `@ask felt` | Waiting for the answer |
| `@result f l s v=1 gf=1.97` | `v`: 1 felt, 0 not felt, 2 skipped |
| `@done felt=18 not=5 skip=1 of=24` | Finished |
| `@stop` | Stopped early |

The 20 Hz `dmV:…,gf:…` stream and the `#` messages are unchanged. The app (`src/app/device.ts`,
`src/app/views/run.ts`) saves a finished run as a `TestRecord` (felt at each filament and spot).

## Phone app

`npm run app:sync` builds the app as `dist-app/` and copies it into the Android project (`android/`, Capacitor).
Inside the phone app Bluetooth goes through `@capacitor-community/bluetooth-le` (`src/app/ble-native.ts`)
because Android and iPhone web views have no Web Bluetooth. The GitHub workflow `android.yml` builds the APK
and publishes it as the `android-latest` release.

### Bluetooth switch (firmware v0.4.2)
- `B 0` / `B 1`: Bluetooth off / on (kept in flash). The device sends `@cfg bt=0` just before it drops the link.
- `D`: disconnect the current app; the device keeps advertising so another phone can connect.
- `@cfg` now carries `bt=0|1`. On the device: Settings, Bluetooth and Disconnect app.

- `C <name>`: the app tells the device what to call it. The device replies `@link name=SoleSense fw=0.4.2 id=<address of the app>` and shows the name and address under Settings, Connection.

- `@cal n= ok=` then one `@calpt gf= dmv=` per point: sent after each calibration save and on `G`. The app keeps a copy.
- `A <gf> <dmv>`: add one point. With `x` (clear) and `w` (save) the app restores its copy if the device reports `@cal n=0`.

### Auto re-zero (firmware v0.4.4)
- At the start of a test, and again when it ends (done or stopped), the device re-zeroes the force reading for 2 s. It prints `# tare <mV> (auto, ...)`.
- If the new zero is more than 0.5 mV from the old one, the tip is probably pressed: the device keeps the old zero and prints `# zero skipped: ...`.
- The test now waits about 3 s (a notice plus the 2 s average) before the first `@switch fil=`.
- Between spots (v0.4.4): after each answer the device shows LIFT OFF until the reading is back near zero (within 0.15 mV for 0.3 s; a click skips, 8 s limit), then re-zeroes for 2 s before the next spot. Not after the last spot, which the end-of-test zero covers. The device sends `@zero` when this starts; both apps show "Lift off, zeroing" until the next `@step`.

### Steadier trigger and long hold (firmware v0.4.5)
- "Target reached" and "lifted" now use a slower filter (about 0.25 s) so hand tremor does not trigger them. The target must be held 0.4 s (was 0.2 s), and the tip must be lifted and quiet for 0.3 s before a spot arms. The on-screen number still uses the fast filter.
- At "Felt it?", any hold (0.6 s or longer, including the 1.5 s long press) selects the highlighted answer; it no longer stops the test. Stop from the device is the long press while pressing a spot or on a message screen, or Q from the app. No app change is needed: the events are the same.

### Noise-aware press detection and click mode (firmware v0.4.6, replaces the v0.4.5 slow filter)
- Filter: trimmed moving average of the last 10 samples (100 ms; the highest and lowest are dropped). 100 ms holds whole cycles of 10 to 50 Hz, so hand tremor (8 to 12 Hz) and mains hum (50 Hz) cancel. About 50 ms delay.
- Noise: the sd of the filtered reading is measured at every zero (2 s). Thresholds come from it: trigger at max(85 percent of the filament's mV, 4 sd); "lifted" below max(40 percent, 2.5 sd). A spot arms after 150 ms lifted, and triggers after about 150 ms over the line, counted leakily (a short noise dip slows it, it does not reset it).
- Drift: during a test the zero follows slow drift while the tip is free (time constant about 1 s) and freezes when the reading leaves the lifted band. autoZero now accepts a large shift when the reading is steady (warming) and refuses only a large unsteady one (a hand on the tip).
- Mode per filament, fixed for the whole filament: `@mode fil=<0..2> auto=<0|1> floor=<gf>` after `@switch fil=`. auto=1 needs 4 sd at most 60 percent of the filament's mV. auto=0 is click mode: the filament is lighter than the sensor can see, the device shows CLICK MODE and the clinician clicks when the filament bends. floor is the smallest force told from noise.
- `R` (new command): "it bent", same as a click on the device during a spot. Works in both modes, so it is also a fallback if the sensor misses a press. `@reached` now carries `m=1` when the press was confirmed by click or `R`, `m=0` when detected.
- Spot buttons: click = it bent, hold 0.6 s = skip, hold 1.5 s = stop. At "Felt it?" any hold selects.
- Apps: the Run page shows "click mode" and "Press until it bends, then confirm" for an auto=0 filament, with an It bent button (key B) on every press screen.

### Back to detection from the calibration (firmware v0.4.7, replaces parts of v0.4.6)
- The pressure head's springs set the force and the filament tip is short (only its diameter matters), so nothing bends: the reading is the force. Click mode, the `R` command, the `@mode` event, `m=` on `@reached` and the app's It bent button are removed.
- Removed the drift tracking during a test: its band (40 percent of the load, about 30 gf for 75 g) absorbed slow presses, so the bar slid back to zero while pressing. Drift is handled by the 2 s zero before each spot instead.
- Reached = 95 percent of the calibrated mV for the load, held about 150 ms (leaky count), but never closer than 4 noise sd to zero. Lifted = under half the load or 2 sd. A short click during a spot does nothing again; hold 0.6 s = skip, 1.5 s = stop.
- If the noise floor is above a load (in practice 1 g, and 10 g on a noisy unit), the device shows NOTE "<load>: sensor floor, reads from N gf" once at that filament, and prints `# fil <f>: reached at <gf> (noise floor <gf>)`. Simulation (spring head, presses up to 1.5x the load): no early triggers; 10 g and 75 g register in about 0.2 s; 1 g only registers from about 5 to 8 gf. Hardware is the fix (more signal).

### Steady-only zero, capped noise guard, OVER (firmware v0.4.8)
- Seen on video (18 Dec, v0.4.7, 1 g spot): rest read a flat 0.0, a light touch jumped straight to 75 (the top of the table) and the spot never registered. Cause: a zero taken while the tip moved sets the zero too high and the noise huge, and 4 noise sd put the trigger past the table.
- autoZero now accepts only a steady reading (sd no more than twice the last noise, at least 0.05 mV, and no more than 10 percent of the top of the table). Otherwise it shows HOLD STILL and tries again, up to 3 times, then keeps the previous zero. Serial: `# zero not steady (...)`, `# zero kept at ...`.
- The noise guard on the trigger is capped at 30 percent of the top of the table, so the trigger is always reachable.
- Past the top of the table the test screen shows OVER (the live view already showed `>75`), the reading line carries `,over:1` (`dmV:<n>,gf:<n>,over:1`; older apps ignore it) and the apps show OVER.

## Firmware v0.5.0: rewritten from the ground up
Same pins, screen area, commands, stream and `@` events; the apps need no change. Press detection lives in
`firmware/solesense_pressure/press_engine.h` (plain C++), and the same file runs in the host simulation `tools/engine_sim.cpp`.
- Filter: median of 5 (removes ADC spikes, which the ESP32 makes while the radio sends), then a 100 ms average (cancels 8-12 Hz hand tremor and 50 Hz hum).
- Every spot: `@zero`, then the device waits until the tip is free and still (0.4 s window, spread under 3 noise sd, 0.15-1.0 mV) and takes that as the spot's zero; after 6 s it uses the steadiest window seen. Then `@step`. The zero is frozen during the press, so the bar follows the press. `@zero` now comes before the first spot too.
- Reached: 1 g on the first clear contact (5 noise sd, at least 0.4 mV, held 0.1 s); 10 g and 75 g at 90 % of the calibrated mV, held 0.15 s. Dips under 40 ms are forgiven while pressed; a release resets the count, so a release or the magnet's bounce cannot fire `@reached`.
- Calibration check: the design expects about 1-2.5 mV per gf. If the 75 gf point is under 5 mV the device shows CHECK CAL (boot, home line, Settings) and prints `# CHECK CAL ...`. The reference table (1 gf 0.01, 10 gf 0.17, 75 gf 1.08 mV) is kept as the default until a calibration is saved.
- Settings > Sensor check: live change in mV from the zero and the peak of a press (hold = zero again).
- Serial per spot: `# spot zero <mV> noise <mV>: contact <mV>, reached at <mV> (<gf>) [<ms>]`.
- Host simulation (30 runs per case; rest waits 10 s hand-held): 10 g and 75 g: no triggers at rest, under-presses (70 %) or after release; about 0.2 s from 90 % to reached. 1 g: 0-3 false triggers in 120 rests, reached 0.04-0.2 s after contact.

### v0.5.1 (after Sam's video of v0.5.0, 18 Dec)
- Seen: on the 1 g spot the reading stayed at a flat 0.0 for a minute while the tip was pressed firmly; at rest it jittered. The display shows only the force direction, so the voltage moved the other way: on this unit it falls when pressed, while the reference table assumed it rises. This also explains the 0.4.x reports (bar empties while pressing; "reached" after release when a zero was taken while pressed).
- Self check before every test (before `@start`): zero, then "press firmly and let go". The device learns the press direction from the sign of the peak, saves it (`dir` in flash) and prints `# self check: a firm press moved the sensor <mV> (mV rises|falls when pressed)`. No movement in 20 s: NO SIGNAL screen, click retries, hold stops. Click or K skips (keeps the saved direction).
- The table is used by size (|mV| grows with the load) along the learned direction; saving a measured table also sets the direction. The reference table keeps the saved direction.
- Each spot's zero ignores the first 0.3 s (the button click's jolt), then needs 0.5 s steady. Contact minimum 0.25 mV.
- Screen only: changes inside the noise (3 sd, at least 0.1 mV) show as 0.0, so the bar is still at rest. The stream and the detector use raw values.
- Simulation with a reversed magnet matches the normal case.
