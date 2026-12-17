# SoleSense firmware (full test flow + app sync, v0.4)

Based on `mustafamoe/sole-sense` `firmware/solesense_pressure`. Adds an animated
SoleSense splash, a live pressure screen, test trials, and a settings menu with
on-device calibration, and a Bluetooth Low Energy link. The serial commands and the `dmV:<n>,gf:<n>` stream that
the web app uses are unchanged.

## Flash it (Arduino IDE 2)

1. Install the **esp32** board package (Boards Manager, by Espressif Systems).
2. Install the libraries **Adafruit GFX Library** and **Adafruit SSD1306**.
3. Open `solesense_pressure/solesense_pressure.ino`. The folder name must match the file name.
4. Board: **ESP32 Dev Module**. Pick the COM port. Close the Serial Monitor and the web app first.
5. Upload. If it stalls at "Connecting...", hold the BOOT button on the board until it starts.

## Using the button

| Where | Click | Hold 1 s | Hold 3 s |
|---|---|---|---|
| Home (live gf) | start test trials (1, 10, 75 gf) | nothing | settings menu |
| Test | next trial | stop | stop |
| Menu | next item | select | select |
| Calibration | save point at the target load | skip this target | cancel |

Settings: Calibrate, Zero (tare), Noise test, SD logging, Show points, Clear points, Back.

## Bluetooth (v0.3)

The unit advertises as **SoleSense** with the Nordic UART service
`6E400001-B5A3-F393-E0A9-E50E24DCCA9E` (RX `...0002...` app to device, TX `...0003...` device to app).
It carries exactly what the USB serial port carries, so the same one-letter commands work.
The web app's **Calibration** page uses it: Device, then "Open calibration".

New command: `P <gf>` records a point and replaces an earlier point at the same load
(`p <gf>` averages into it). Calibration from the app is `x`, `t`, `P 1`, `P 10`, `P 75`, `w`.

If the sketch is too big for the default partition, choose Tools, Partition Scheme, "Huge APP (3MB No OTA/1MB SPIFFS)".

## Screen

This unit's case hides roughly the top 10 to 14 rows of the OLED. Every screen draws only in rows 16 to 63
(`UI_TOP` in the sketch). Keep new screens inside that area.

## Button map (v0.3)

On-device calibration moved into the settings menu (hold 1.5 s, Calibrate): wait for the load, press onto the balance,
click to record, "Happy with this?", then the next load. Set `CAL_FIRST_MODE = true` to start in it at power-on.


## v0.4: the full test

Power on: logo, then a menu with **Start test** and **Settings**. Click = next, hold 1 s = select, hold 1.5 s = settings.

- **Start test** runs filament 1 g (green), 10 g (blue), 75 g (red); for each, the right foot then the left, spots 1 to 4.
  Press until the target force is reached: the screen flashes, then "Felt it?" (click = switch, hold 1 s = choose).
  Between filaments and feet a screen tells you what to switch; click to continue. Hold 3 s stops the test; hold 1 s while
  pressing skips the spot.
- **Settings**: Feet (both / right / left), each filament on or off, Calibrate, Live reading, Zero, Noise test, SD logging, points.
  The choices are saved and shared with the app both ways.
- The app can start the test, answer and change options over Bluetooth or USB (`docs/DEVICE_PROTOCOL.md`).
