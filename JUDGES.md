# SoleSense: notes for the judges

Tatweer Hackathon Edition 2 · Track 2: Community · Submitted by Sam (GitHub `samhnoah`), 42 Abu Dhabi

SoleSense is a low-cost handheld tester for the diabetic foot-sensation check, so patients and their families can do the check at home and clinicians can follow the results. It presses the sole with a force it can measure, so every touch becomes a number on record.

**Everything to open, in one place**

| What | Link |
| --- | --- |
| Demo video (working MVP) | https://youtu.be/OCludIV_7ec |
| Test with real people, session 1 (15 Dec, 76 s) | https://drive.google.com/file/d/1VOC6joZnSwPr0_ICLjJvKxRXNQsi7L9n/view |
| Test with real people, session 2 (15 Dec, 32 s) | https://drive.google.com/file/d/1tk0eVNM6jfRMt-cdyBGbYTrI5zO5ihjG/view |
| Live website | https://samhnoah.github.io/solesense-web/ |
| Web app (patients, test, results) | https://samhnoah.github.io/solesense-web/app.html |
| Android app (APK) | https://github.com/samhnoah/solesense-web/releases/tag/android-latest |
| Device hardware (CAD, print files, assembly guide, foot guide) | [`hardware/`](hardware) in this repository, linked from [mustafamoe/sole-sense](https://github.com/mustafamoe/sole-sense) |
| Device firmware v0.4 | [`firmware/`](firmware) |

## The problem in Al Dhafra

Diabetes can damage the nerves in the feet (peripheral neuropathy). People slowly lose the feeling of pain and pressure, so small cuts and sores go unnoticed and can become ulcers and infections. An estimated 6,000+ people in Al Dhafra live with diabetes ([M42 / ICLDC, 2024](https://www.wam.ae/en/article/b2csh2p-m42s-icldc-open-dhafras-first-one-stop)). The usual check presses a thin nylon monofilament on set spots of the sole. It needs trained hands, is normally done at a clinic visit, and the result is rarely kept as a number that can be compared over time.

## What we built

1. **The device.** A 3D-printed handle with a slim pressure head. A magnet moves against a printed spring when the tip is pressed, and a 49E Hall sensor reads the movement. An ESP32 microcontroller turns that into grams-force (gf) using a calibration table, shows it on a small OLED screen, and can log to a microSD card. One button runs the whole test on the device alone.
2. **The clear foot guide.** Laser-cut 3 mm acrylic in five sizes, left and right. Four numbered openings show the standard test sites: big toe and the 1st, 3rd and 5th metatarsal heads. The carer places it on the foot, notes the spots, removes it and tests.
3. **The app** (web and Android). Patient records, a guided test (1, 10 and 75 gf at four sites per foot), results graded per site, IWGDF (International Working Group on the Diabetic Foot) risk category and next-test date, and alerts for the clinician. English and Arabic. It connects to the device over Bluetooth Low Energy or USB.

## How the data flows

```mermaid
flowchart LR
  A[Tip pressed on the sole] --> B[Magnet moves against printed spring]
  B --> C[49E Hall sensor voltage]
  C --> D[ESP32: tare + calibration table -> gf]
  D --> E[OLED: live force, felt / not felt]
  D --> F[microSD log]
  D -->|Bluetooth LE or USB serial| G[SoleSense app]
  G --> H[Patient record: 4 sites x 2 feet x 1/10/75 gf]
  H --> I[Site grade, IWGDF risk, next test date]
  I --> J[Clinician alerts]
```

Data structures: the device protocol is in [`docs/DEVICE_PROTOCOL.md`](docs/DEVICE_PROTOCOL.md) and [`docs/BLE_PROTOCOL.md`](docs/BLE_PROTOCOL.md). The app's records (clinics, clinicians, patients, tests, alerts, device) are defined in `src/app/store.ts`, and the grading rules in `src/app/rules.ts` (see [`docs/APP.md`](docs/APP.md)).

## How to run it

- **Website and app:** open the links above in Chrome or Edge. To run locally: `npm install`, then `npm run dev`.
- **Firmware:** Arduino IDE 2, board package *esp32*, libraries *Adafruit GFX* and *Adafruit SSD1306*, board *ESP32 Dev Module*. Open `firmware/solesense_pressure/solesense_pressure.ino` and upload. Details in [`firmware/README.md`](firmware/README.md).
- **Hardware:** print and assemble from [`hardware/`](hardware) (assembly video and PDF are there). Cut the foot guide from the SVG files in `hardware/accessories/clear-foot-guide`.

## Testing with real people

On 15 December two volunteers each had the check done on their own foot with the guide and the device (videos above). Both agreed to take part; no names are recorded.

What we learned:
- The guide made it easy for someone without medical training to find the four sites, so the check did not need a professional.
- The display gave an immediate reading, so the tester knew when the target force was reached.
- The force range of the head is small (about 1.4 mV for 0 to 75 gf), so the 1 gf level is close to the sensor noise. We added on-device calibration and a fallback table in firmware v0.4; a stronger magnet or a small amplifier is the next hardware fix.

## What is new

- **A measured force instead of a feel.** A plain monofilament gives no number. SoleSense shows and records the force of each press, so the same check can be repeated the same way and compared over months.
- **Made for the home.** The clear guide plus the device's step-by-step screens let a family member do the full check; the app turns it into a record a clinician can follow.
- **Low cost and open.** Printed parts, common electronics (ESP32, Hall sensor, OLED) and laser-cut acrylic, with all files open.

Existing options and the difference: manual monofilament kits are cheap but give no number and no record; biothesiometers and vibration testers are clinic equipment and more expensive. SoleSense aims to be cheap enough for home use while keeping a measured, logged result.

## What is real and what is not yet

| Part | Status |
| --- | --- |
| Printed device, Hall sensor, live OLED reading | Working hardware, shown in the videos |
| Firmware v0.4 on-device test flow and Bluetooth link to the app | Implemented; earlier versions were checked in a host simulation, and the demo video shows what runs on the real device |
| Clear acrylic foot guide | Laser-cut and used in the tests |
| Website, web app, Android app | Live; the patients in the app are fictional sample data |
| Force accuracy at 1, 10 and 75 gf | Design targets; calibration against a precision balance is still to be done |
| Clinical use | Not validated; this is an experimental prototype, not a medical device |
| Vibration head (128 Hz) | Designed, not built; the app step stays off until it exists |

## Credits and tools

- Website, app, firmware v0.4 and this submission: Sam (`samhnoah`).
- Device hardware (CAD, printing, assembly guide) and the original firmware: the 42 Abu Dhabi robotics team ([mustafamoe/sole-sense](https://github.com/mustafamoe/sole-sense)), linked here rather than copied, so its history stays with its authors.
- AI tools used: Claude (Anthropic) for code, documentation, the foot-guide cut files and the submission text. Commits authored "Claude" were made through Claude Code sessions on this account.
