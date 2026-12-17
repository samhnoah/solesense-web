# SoleSense app

`app.html` is the clinic and home app: patient records, the full
foot-sensation test, results with suggestions, and device control. It uses the
website's identity (ink, teal, amber, coral; VG5000 and Jost) with a light mode,
larger text, and Arabic (Noto Kufi Arabic, right-to-left).

It is an experimental prototype. All people in it are fictional sample data.

## Who uses it

| Role | Sees | Main screens |
| --- | --- | --- |
| Clinician (doctor, nurse, podiatrist) | Every patient in their clinic | Dashboard, Patients, Alerts, Device |
| At home (person with diabetes and a helper) | Only their own record | Home, History, Device, Me |

There are no passwords yet: the start screen picks a sample user.

## The test

Four sites per foot, the windows of the clear foot guide: big toe and the 1st,
3rd and 5th metatarsal heads. Right foot first.

1. **Pressure head.** *Standard:* 10 gf at each site, then 1 gf if felt or 75 gf
   if not (16 presses). *Full:* 1, 10 and 75 gf at every site (24 presses).
2. **Vibration (optional, off by default):** change to the vibration head and test 128 Hz, felt or not felt, at the same 8 sites. The vibration head is planned, so this step stays off until it exists.
4. **Wound check:** "Any wound, blister, cut, redness or swelling?"

At home the screens address the helper, with larger buttons.

## What the app concludes

All rules are in `src/app/rules.ts` and are a **draft for clinical review**:

| Output | Rule |
| --- | --- |
| Site grade | Normal (10 and 1 gf felt), reduced fine touch (10 felt, 1 missed), protective sensation lost (10 missed, 75 felt), no pressure felt (10 and 75 missed) |
| LOPS | 10 gf missed at any site, or vibration missed at either big toe |
| IWGDF risk | IWGDF 2023 table, using LOPS from the test and PAD, deformity, ulcer, amputation and kidney disease from the record |
| Next test | 12, 6, 3 or 1 month(s) for risk 0, 1, 2, 3 |
| Alerts to the clinician | Wound reported; new loss of sensation; risk category went up |

Suggestion wording, for the clinician and for the patient, is in
`src/app/i18n/en.ts` and `ar.ts` under `advice`.

## Data

Phase 1 stores everything in the browser (`localStorage`). The shapes in
`src/app/store.ts` are the future database tables: clinics, clinicians,
patients, tests, alerts, device.

## Phases

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Web app, simulated device, local storage, English and Arabic | Done |
| 2 | Supabase: email and Google sign-in, clinics and roles, invite codes, sync, alerts across devices | Needs a Supabase project |
| 3 | Phone app (Capacitor) for iPhone and Android, Wi-Fi link to the device | Needs the firmware to follow `DEVICE_PROTOCOL.md` |
| 4 | SD-card sync, calibration flow, firmware updates from the app | After phase 3 |

## Files

| Path | Contents |
| --- | --- |
| `app.html` | Entry page |
| `src/app/main.ts` | Router, top bar, sign-in screen |
| `src/app/views/` | Clinician screens, test and result, home screens, device |
| `src/app/rules.ts` | Grading, LOPS, IWGDF risk, alerts |
| `src/app/store.ts` | Data shapes and sample data |
| `src/app/device.ts` | Simulator, USB (bench firmware) and Bluetooth |
| `src/app/serial.ts` | USB serial link to the bench firmware |
| `src/app/i18n/` | English and Arabic text |
| `src/styles/app.css` | App styles, both themes |
