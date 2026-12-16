# Proxima

Reader-side detection of NFC "Ghost Tap" relay attacks on contactless cards,
from the timing of the SELECT PPSE and SELECT AID commands. The reader is an
ESP32 + PN532; the detector, collector, and demo run on a laptop. No RF/SDR
hardware is used, and the method works only from data a reader can measure in
software.

> **Private project.** This repository is shared privately for review only.
> It was carried out under a non-disclosure agreement with VirtuThinko.
> Please do not redistribute or make it public. © 2026 Maryam Shaaban. All rights reserved.

## What is here

| Folder | What it is |
|---|---|
| `firmware/` | ESP32 reader firmware (Arduino) and the PN532 library patch that removes the library's fixed waits so the card's true response time can be measured |
| `collection/` | Scripts to record timing sessions and to audit the dataset |
| `detector/` | The detector: feature extraction, the per-card check, the cold-start check, and the OR-ensemble, with their tests |
| `analysis/` | Feature extraction and threshold-baseline helpers used in the analysis |
| `models/` | The frozen random-forest models the detector loads (`models/` is the standard set; `models/fast_mode/` is the faster variant) |
| `demo/proxima_pay/` | The reader server (talks to the ESP32 + PN532 over USB and runs the detector), port 5000 |
| `demo/vt_console/` | The console: sign-in, pages, and the alert email, port 5100 |
| `start_demo.bat` | One-click start for both servers on Windows |

The training dataset, raw results, the thesis, and private project notes are
**not** included.

## Requirements

- Python 3.14 (`pip install -r requirements.txt`)
- Arduino IDE with the ESP32 board package, for the firmware
- An ESP32 + PN532 (SPI), for live capture (the demo also has a replay mode that
  needs no hardware)

## Run the demo

1. Install the Python packages:
   ```
   pip install -r requirements.txt
   ```
2. Create the first admin account (one time):
   ```
   python demo/vt_console/server.py add-admin
   ```
3. For the alert email, set these environment variables (never commit them):
   ```
   PROXIMA_SMTP_USER       the sending Gmail address
   PROXIMA_SMTP_PASSWORD   its app password
   ```
   The email feature simply stays off if they are not set.
4. Start everything:
   ```
   start_demo.bat
   ```
   This opens the reader server (port 5000) and the console (port 5100), then
   opens `http://127.0.0.1:5100` in the browser. Sign in with the admin account.

To run with real hardware, flash `firmware/04_reader_firmware` after replacing
the PN532 library files with the patched versions in
`firmware/pn532_library_patch/`. Without hardware, use the console's **Replay**
page.

## Notes

- Accounts are stored in a `users.json` created at runtime; it is git-ignored and
  holds only a scrypt hash of each password, never the password itself.
- Everything runs on `127.0.0.1`; nothing connects to any bank, card scheme, or
  payment gateway.
