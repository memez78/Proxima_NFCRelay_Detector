# Hardware test of the live demo (Per-card regression-residual detector + OLED firmware 06)

Rewritten 2026-10-29 for the V2 app (the old version described the removed forest pipeline); steps 3 and 9 updated the same day
for the new React page (`interface/`). **Not run yet with firmware 06.**
Everything here is a demo check, not research: no research data is collected, the results are written only to
`data/demo_runs/`, and nothing here may be reported as a detector accuracy result. The frozen V2 parameters and all
validation results come from **firmware 04 with no OLED**; firmware 06 with the OLED was never measured for research.

## 0. What you need
- ESP32 + PN532 (SPI mode switches as in the research build), USB cable, the LEGO jig and spacers (5 mm, 11 mm).
- SSD1306 OLED 128x64, I2C address 0x3C: **VCC -> 3.3 V, GND -> GND, SDA -> GPIO 21, SCL -> GPIO 22.**
  PN532 stays on SPI: SCK 18, MISO 19, MOSI 23, SS 5.
- One of the enrolled cards (card_1 ... card_5; card_6 works but its per-card check always abstains, so a clean tap gives TIMING CHECK PASSED like an unknown card).
- For the real-hop relay: a second device on the same network running `collection/echo_server.py`.

## 1. Check the libraries (Arduino IDE)
Board package **esp32 by Espressif 3.3.12**. Libraries in `Documents\Arduino\libraries`:
`PN532`, `PN532_SPI` (must be the project's patched2 copy), `Adafruit SSD1306` 2.5.17, `Adafruit GFX Library` 1.12.6,
`Adafruit BusIO` 1.17.4. The patched2 check is automatic: `python demo/proxima_pay/test_server.py` prints
"installed PN532_SPI library = the project's patched2 copy (byte for byte)". Do not continue if that line says FAIL.

## 2. Put firmware 06 (OLED demo) on the ESP32
1. Close every Serial Monitor (the upload needs the port).
2. Arduino IDE -> File -> Open -> `firmware/06_oled_display/06_oled_display.ino`.
3. Tools: Board **ESP32 Dev Module**; Upload Speed 921600; CPU 240 MHz; Flash 80 MHz, QIO, 4 MB; Partition Default;
   Core Debug Level None; PSRAM Disabled; Port = the ESP32's port (COM4 on this laptop).
4. Upload. (Claude compiled an earlier version of this file with these settings on 2026-10-29: 313,860 bytes, no errors. It has not
   been uploaded by Claude.)
5. Expected right after the upload: the OLED shows **"Proxima / tap your card"**.
6. Serial Monitor at **921600** baud, line ending **Newline**, press EN on the ESP32. Expected:
   `READY,patched2`. Then type: `PING` -> `PONG`; `V,MEASURING` -> `V,OK` and the OLED shows MEASURING;
   `V,RETRY` -> `V,OK` and NO RESULT; `V,READY` -> `V,OK`.
   - `ERROR,OLED not found ...` -> check OLED wiring (3.3 V, SDA 21, SCL 22, address 0x3C).
   - `ERROR,PN532 not found ...` -> check SPI wiring and the PN532 switches, replug USB.
   - `READY,original` or `READY,patched` -> wrong PN532 library; the app will refuse it.
7. **Close the Serial Monitor.**

**Rollback.** Research firmware: open `firmware/04_reader_firmware/04_reader_firmware.ino`, same settings, Upload,
disconnect the OLED; check `READY,patched2` and `V,READY` -> `ERROR,unknown request`. Previous 06: copy
`firmware/archive/06_oled_display_before_2026-10-29/06_oled_display.ino` into an empty folder named `06_oled_display`
somewhere outside the project (the folder name must match), open and upload it. Research collection always uses 04 with
the OLED disconnected.

## 3. Start the app and connect
1. `python demo/proxima_pay/server.py` - expect "Detector: hybrid detector (per-card regression-residual check + OR-ensemble; z-score shown, not voting)."
   If it stops with "does not match the frozen hash", the parameter file was changed: stop.
   The page is already built (`interface/dist`). Only after changing `interface/src` run, in `demo/proxima_pay/interface`:
   `npm install` (once) and `npm run build`. Node.js is not needed to run the demo itself.
2. Open http://127.0.0.1:5000. The sidebar should say "Backend connected" (red "Backend unreachable" = the server is
   not running). Keep **Live** selected (Preview is made-up numbers with no reader; its runs say PREVIEW).
3. Operator view: **Advanced setup** -> Serial device (COM4) -> **Connect reader**. Merchant view: right panel, Reader
   -> port -> **Connect**, or "Connect reader" on the terminal screen.
4. Expected: the reader badge turns READY; Diagnostics -> "ESP32 firmware 06_oled", "PN532 library patched2"; the event
   log says "Reader connected · COM4 · firmware 06_oled · PN532 patched2". The OLED flashes MEASURING then shows
   "Proxima / tap your card" (that is the connection check).
   - Firmware shown as "04_reader" -> research firmware is on the board: works, but nothing shows on the OLED.
   - An error naming 'original' or 'patched' library -> wrong library; the page refuses it (correct behaviour).
   - The OLED stays on READY during taps -> the older 06 is on the board; reflash step 2.

## 4. Genuine tap (relay OFF)
1. Put the card in the jig at **5 mm corner or 11 mm center** (the only positions in the validation).
2. Choose the card in the list (the reader never reads the card number; you tell it which card it is).
3. Operator view: Condition **Direct**, press **Start Test** (merchant view: Normal tap, enter an amount, **Charge**).
   Expected: OLED **MEASURING**; the page shows Baseline 0-30 then Decision Window 0-10 (merchant: a % ring); then the
   same outcome on both: page GENUINE / OLED "GENUINE timing ok", page SUSPECTED RELAY / OLED "SUSPECTED relay timing",
   page VERIFY PIN / OLED "VERIFY PIN", page TIMING CHECK PASSED (unknown card, all clean) / OLED "PASSED card not profiled"
   (flash firmware 06 first). The result card says which OLED screen to expect ("OLED should show: ...").
4. Do 5 genuine taps per card you will show. Write down each verdict, the V1 comparison, "Basis" (z values) and the
   gap with its range (all on the result card, also in `data/demo_runs/server_demo_<date>.csv`).
5. If genuine taps often give SUSPECTED RELAY or VERIFY PIN, do NOT change any threshold: write it down. It can mean the
   position differs from the enrolled ones, or that the OLED setup shifts the timing (step 5 checks that).

## 4b. New: the OR-ensemble on live taps (not yet run)
The hybrid detector also uses the OR-ensemble (models in `models/`). It was only scored on recorded and simulated windows, so the first live taps are its first real test.
Do 10 genuine taps per card you will show and write down every tap that is called RELAY: the result card lists the OR-ensemble as "Triggered" and the demo log
(`data/demo_runs/server_demo_<date>.csv`) has an `ensemble_fired` column. On development data about 1 genuine window in 100 fires with each card held out one at a time (1.8 %), about 4 in 100 on a chip type never seen (11.4 % on the shared chip); many more
means the live setup (OLED, position) differs from the recorded one. Do not change any limit: write it down.

## 4c. New: fast mode (10 + 10 pairs) on live taps (not run: owner decision 9 Nov, future work)
Fast mode was checked on existing data only (notebook Step 8.7, development data, each card held out). Its saved models were built from all 272 sessions, so live taps would be development observations (tap time, gate trips, verdicts), not a validation.
Tick **Fast mode** in Advanced setup. Do 10 genuine taps per card you will show and 10 relayed taps (Software, 2 ms and 10 ms), write down every verdict
and the tap time. A clean fast tap must read TIMING CHECK PASSED (never GENUINE). Compare with the same taps in the 30 + 10 design; do not change any limit.

## 4d. New: a network the detector has never seen (not run: owner decision 9 Nov, future work)
Freeze first: write the date and "frozen detector, no change after this test" in `docs/trial_log.md` before collecting. If 10 + 10 is scored too, write before collecting that 30 + 10 is the main result, that 10 + 10 is scored on pairs 1-20 of the same taps, and that both are reported whatever they show. Run 4d before trying fast mode on that network.
- Network: a router or phone hotspot of your own that the detector has never seen (CLAUDE.md: relayed traffic stays on devices you own). Run `echo_server.py` on a second device of yours on that network.
- Cards 1 to 5 (enrolled, so the per-card check can run); 5 mm corner and 11 mm center, plus 23 mm corner for card_1 and card_4.
- Per card and position: 2 sessions (one genuine-only, one with `block_poisoned`, the relay on from the first pair). About 24 sessions in all.
- Score once with the frozen hybrid detector, report every number (false alarms, early-onset caught) with the rule of three for zero events, good or bad.
- Stacking lost on development data (trial log Appendix AW), so it is not scored here.

## 5. Optional but recommended: does the OLED setup shift the timing?
Same card, same position, 5 genuine taps with firmware 04 and the OLED disconnected, then 5 with firmware 06 and the
OLED connected. Compare `window_ppse_ms` and `window_gap_ms` in the demo log. A clear shift (more than the tap-to-tap
spread) means the OLED setup is not the setup the frozen parameters describe; say so in the demo.

## 6. Relay rehearsal
- **Software delay (injected on the laptop, not a real relay):** Advanced setup -> Condition **Software** -> 10 ms
  (allowed 1-200 ms; above 20 ms is outside the tested 2-20 ms range and the page says so). All 40 pairs of the next tap,
  baseline included, are delayed (relay from the first pair). Expected: usually SUSPECTED RELAY; in the held-out
  injected-delay test at 10 ms with the earlier V2 detector, 92.9 % of such windows were RELAY, 6.7 % UNCERTAIN and 0.4 % GENUINE (firmware 04,
  no OLED). A GENUINE here is shown on the page as "a miss".
- **Real network hop (not a radio relay):** start `echo_server.py` on the second device, Condition **Network** -> its
  IP (the page only accepts a private address: 10.x, 172.16-31.x, 192.168.x or 127.x). Same expectations; in the validation with the earlier V2 detector 8.3 % of relay-from-first-pair windows passed as GENUINE (the hybrid detector's figures are in the trial log, Appendix AY.4).
- With a real hop the baseline check may reject the tap ("NO RESULT" on the OLED, "baseline timing jumped" on the
  page) because network jitter changes the baseline. That is the live-only safety check doing its job, not a crash.
- Set the condition back to **Direct** before genuine taps.
- A software-delay or network-hop result shows the detector reacting to added timing. It is not a demonstration of
  catching a physical RF relay (Ghost Tap); say so if asked.

## 7. Failure checks (each should end with NO RESULT on the OLED and a plain message on the page)
- No card on the reader -> "No card found". **Time how long this takes** (it depends on the PN532's search time,
  which the code cannot tell us).
- Lift the card during a tap -> "3 failed readings in a row".
- Pull the USB cable during a tap -> "The reader stopped answering"; the page shows "No Detector Result" (merchant:
  "Card read error"), the reader badge goes back to NOT CONNECTED, the OLED shows NO RESULT (if it still has power).
  Plug it back, Connect reader again. No old verdict may stay on the page or the OLED.
- Stop the echo server during a relayed tap -> "The real network hop failed".

## 8. What to report back
Firmware and library from the connect line; the per-tap table from step 4 (or the demo CSV); results of step 5 if
done; anything that showed different words on the OLED and the page; how long a normal tap and a "no card" tap took.

## 9. The 8 checks of the demo, and what proves each one
| # | Check | Where | Evidence to keep |
|---|---|---|---|
| 1 | Firmware 06 boots with `READY,patched2` | step 2.6 | Serial Monitor screenshot or the typed lines |
| 2 | OLED commands work | step 2.6 | photo of the OLED for MEASURING, NO RESULT, READY |
| 3 | Backend identifies firmware 06 + patched2 | step 3.4 | Diagnostics page screenshot |
| 4 | Page shows the real reader state | steps 3.4 and 7 (USB pull) | screenshots: READY, then NOT CONNECTED after the pull |
| 5 | Genuine run completes, page and OLED agree | step 4 | demo CSV rows + photo of OLED next to the page, per tap |
| 6 | Software delay behaves as set | step 6 | demo CSV (`relay_mode` laptop, `injected_delay_ms`) |
| 7 | Network hop runs, or its failure is reported | steps 6 and 7 | demo CSV row, or the error text on the page |
| 8 | No stale verdicts after failures | step 7 | OLED photo showing NO RESULT + page showing no verdict |

All of this is demo evidence in `data/demo_runs/`, never research data. If genuine taps with the OLED give SUSPECTED
RELAY or VERIFY PIN noticeably more than with firmware 04 (step 5), write it down as a finding; do not change thresholds.
