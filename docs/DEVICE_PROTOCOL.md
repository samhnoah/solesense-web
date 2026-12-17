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
