# SoleSense firmware (bench UI, v0.2)

Based on `mustafamoe/sole-sense` `firmware/solesense_pressure`. Adds an animated
SoleSense splash, a live pressure screen, test trials, and a settings menu with
on-device calibration. The serial commands and the `dmV:<n>,gf:<n>` stream that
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
