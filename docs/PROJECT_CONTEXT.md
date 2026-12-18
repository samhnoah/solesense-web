# SoleSense: project context for a new chat

Read this first in a new chat. It holds the facts, decisions and open issues so nothing has to be re-explained.

## The person
- Sam (GitHub `samhnoah`). Studied medicine, now studies at 42 Abu Dhabi. Entry/internship level in front-end (HTML, CSS, JavaScript, Vue).
- Preferences: explain every acronym next to the word, letter by letter. Give historical background where it helps understanding.
- Mostly talks by voice: keep replies short and speakable, ask questions in plain words, never in widgets or cards. If it sounds like a side conversation with someone nearby, say so and wait.
- Standing rule: every change Sam asks for applies to all three: the web app, the phone app (same code, rebuilt as the APK) and the device firmware, unless he says otherwise.
- Wants the working copy in the cloud (chats and repos), not on the laptop.
- Laptop is Windows. Arduino IDE 2.3.11. Board: ESP32 Dev Module on COM11 (CP2102 driver). Libraries: Adafruit GFX, SSD1306, BusIO. Phone: Android (no iPhone).
- Sam flashes by unzipping the firmware zip and pressing Upload. The compile step is slow, so put all firmware changes into one release.

## The device
A handheld tester for foot sensation in diabetes (monofilament style).
- Parts: 49E Hall sensor, ESP32-WROOM-32, SSD1306 128x64 one-colour OLED, one button on GPIO27, optional microSD and a motor gate.
- The top 16 rows of the OLED are hidden by the case. Everything is drawn in rows 16 to 63 (`UI_TOP = 16`).
- Three filaments, colour-coded: 1 g green, 10 g blue, 75 g red.
- Default test: both feet, right first, then left; spots 1 to 4 per foot (spot 1 is the big toe); filament by filament (1 g, 10 g, 75 g). Feet (right, left, both) and filaments (any subset) are options.
- The device works fully alone. Every option is also in Settings and is mirrored both ways with the apps.

### Button
- Click (under 0.6 s) moves to the next item. Hold 0.6 to 1.5 s selects. Hold 1.5 s is the long press: stop or cancel inside a test.
- Home menu: Start test (subtitle pressure) or Settings. A hold selects the highlighted item; the long press does the same there.

### Test flow on the device
Logo animation, then home. Start test: a screen says which filament to put on, then which foot. Press until the target force is held for 200 ms (95 percent of target). The screen flashes. The device asks "felt it?" (click Yes/No) or the app answers. Lift off between spots. Hold 1 s skips a spot. At the end: counts of felt, not felt, skipped.

### Calibration
- Table of points (gf, dmV) in flash (Preferences namespace `solesense`). Piecewise linear. Tare is zero.
- Direction is read from the highest-load point. A light point may sit just below tare because of noise.
- Current calibration (from the photo of Settings, Show points): 1 gf -0.30 mV, 10 gf +0.17 mV, 75 gf +1.08 mV.
- Firmware sets the 1 gf point to +0.01 mV when it reads at or below zero. If the device has no valid table it loads the factory table: 1 gf 0.01 mV, 10 gf 0.17 mV, 75 gf 1.08 mV.
- Why the apps said "not calibrated": the old check read the direction from the first (negative) point and called the table invalid. Fixed.
- Hardware warning: the whole range is only about 1.4 mV. The ESP32 ADC steps are about 0.8 mV. So 1 gf is hard to tell from noise and rest may read a few gf. Fixes are hardware: magnet closer or stronger, a small amplifier, or a head that moves the magnet further. If the 1 g test triggers by itself, raise the 1 gf value (for example to 0.05 mV).

### Bluetooth
- BLE (Bluetooth Low Energy), Nordic UART service. Name SoleSense. Service `6E400001-B5A3-F393-E0A9-E50E24DCCA9E`, RX `...0002...` (app to device), TX `...0003...` (device to app). 20-byte chunks.
- Settings has Bluetooth (on/off, remembered) and Connection (app name and address; hold to disconnect). Home shows "BT" when linked, "BT off" when off.
- Full command and event list: `docs/DEVICE_PROTOCOL.md`.

## Software
- Repos:
  - `samhnoah/solesense-web`: website and app. Pages deploy from `main`. Site: https://samhnoah.github.io/solesense-web/ . App: .../app.html . Run test page: .../app.html#/run .
  - `samhnoah/sole-sense`: Sam's copy of Mustafa's repo (old v0.1 firmware). Putting v0.4 firmware and a calibration log there was offered; Sam has not answered.
  - Collaborator `ahamedinmotion` must be invited by Sam himself.
- Firmware: `firmware/solesense_pressure/` v0.5.1, rewritten from the ground up (18 Dec, Sam's request): `solesense_pressure.ino` + `press_engine.h` (filter + spot state machine, also run by `tools/engine_sim.cpp`). 1 g = first clear contact; 10 g and 75 g = 90 % of calibrated, held 0.15 s; zero per spot when the tip is still; release cannot trigger. Protocol unchanged. Syntax-checked and simulated only; not yet compiled on hardware. Likely root cause of the 0.4.x trouble: the reference table (75 gf = 1.08 mV) is about 100x smaller than the design predicts (1-2.5 mV per gf), so every touch reads as 75 gf; the device now says CHECK CAL. v0.5.1 adds a self check before every test that learns the press direction (Sam's v0.5.0 video: pressing read a flat 0.0, so the voltage falls when pressed on this unit). Next: flash, Settings > Sensor check to see the mV of a 75 g press, then Settings > Calibrate on the balance.
- Web app: TypeScript, Vite, hash routing, localStorage (`ss.app.v1`), English and Arabic (RTL). Web Bluetooth works in Chrome and Edge (desktop and Android). Web Serial for USB.
- Phone app (Android): Capacitor 8.7 wrapping the web app, `@capacitor-community/bluetooth-le` 8.4.0, app id `com.batlabs.solesense`. Built in GitHub Actions (workflow "Build Android app") and published to https://github.com/samhnoah/solesense-web/releases/tag/android-latest as `SoleSense.apk`. Plugin 9.x needs a newer Android Gradle plugin, so stay on 8.x.
- Run test page: requirements checklist (patient chosen, device calibrated, device on home screen), alerts and fix links when Start is pressed with something missing; the patient is mandatory. The run shows at once on Start. Bluetooth on/off and Disconnect buttons. Calibration backup in the app, restored if the device reports an empty table.

## Working notes (for Claude)
- `gh` cannot use GraphQL here: use `gh api` REST for pull requests and merges.
- The sandbox cannot reach Gradle or Google hosts, so Android builds only run in GitHub Actions.
- There is no ESP32 toolchain in the sandbox: firmware is checked with a host simulation only. Say so every time.
- Simulation harness and fake-firmware web test live in `/tmp` and may be gone. Rebuild if needed.

## Not verified on real hardware yet
- Firmware v0.4.x compiled and run on the ESP32 (only simulated).
- The Bluetooth link between device and apps, the phone app on a phone, and the full test run.

## Open items
- Hardware sensitivity (see above). In simulation 1 g only registers from about 5 to 8 gf (its 0.01 mV is under the noise); 10 g fires at about 11 to 13 gf, 75 g at 75. Real fix: more signal (magnet closer, amplifier).
- Optional: beep on the device (piezo on GPIO26, not confirmed present).
- Optional: put firmware and calibration log in `samhnoah/sole-sense`.
- Optional: Wokwi (online ESP32 simulator) preview; a new demo pin for the slim head.

## Where the last chat ended (18 Dec)
Done and merged to `main`:
- Firmware v0.4.2: full on-device test, settings synced both ways, Bluetooth on/off and Connection screen, long press 1.5 s, hold selects on home, guided calibration offered when uncalibrated, factory calibration table, 1 gf point set to +0.01 mV when at or below tare, calibration sent to the app.
- Web app: desktop redesign following the landing page, Run test page with requirements checklist and alerts, mandatory patient, instant start, Bluetooth buttons, connection details, calibration backup and restore.
- Phone app: Android APK builds in GitHub Actions and is published at the `android-latest` release. It checks that phone Bluetooth is on.
- This file.

Sam's last firmware zip was flashed? Not confirmed. Ask what the home screen's bottom line says after flashing, and what Settings, Show points lists.

Next steps, in order:
1. Confirm Sam flashed the latest zip and that it compiled (it was only simulated). If there is a compile error, ask for the exact text.
2. Check calibrated state on the device, web app and phone app.
3. Run a real test over Bluetooth from the web app, then from the phone app.
4. Check the 1 g filament does not trigger by itself at rest; if it does, raise the 1 gf value (about 0.05 mV).
5. Tackle the sensor sensitivity (hardware) if readings stay weak.

## Prompt to start a new chat
Read docs/PROJECT_CONTEXT.md in my GitHub repo samhnoah/solesense-web (add the repo to the session if needed). That file is the full context for SoleSense: my preferences, the device, the firmware, the web and phone apps, what is verified and what is not. Follow its "Next steps". Keep replies short and speakable, because I talk by voice. Explain every acronym next to the word, and give historical background where it helps.
