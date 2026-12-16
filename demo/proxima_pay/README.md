# Proxima Pay (local, self-hosted demo)

Files in this folder: `interface/` (the page: a React interface from the Figma design, built once to static files in
`interface/dist/`, which `server.py` serves; source in `interface/src/`), `server.py` (the backend - talks to the ESP32 + PN532 over USB
and decides with the official detector), `test_server.py` (tests, run with `python demo/proxima_pay/test_server.py`;
last results in `test_results_server.txt`), `HARDWARE_TEST.md` (the real-hardware test procedure, not yet run). No internet connection, no account, no cloud.

**Detector: the hybrid detector** (`docs/trial_log.md` Appendices AL, AU and AY). A tap is RELAY if the per-card regression-residual check
(`detector/card_regression_detector.py`) says RELAY, or if the OR-ensemble (`detector/ensemble_detector.py`: pair-level RF model,
window-level RF model and standard-deviation rule, models in `models/`, sha256 checked at start) says RELAY. Otherwise the per-card check decides: GENUINE, or
UNCERTAIN (page: VERIFY PIN) for a gap outside the card's range. A cold-start card (no line) whose checks are all clean is also shown as GENUINE (internal verdict NO_RELAY_SIGNS;
owner decision 23 Nov 2026: one word for "no check fired"). Without the line, a relay running from the first pair cannot be seen.
The robust z-score rule is still worked out inside the frozen per-card code and shown in the evidence table, but since 10 November 2026
it does not vote (Appendix AY: chosen on development data, no untouched test of this setting yet).
The earlier variant is computed on the same pairs and shown beside it **for comparison only**; it never decides.
The OR-ensemble was tested on recorded data only (false alarms on development data: 1.8 % of genuine windows with each card held out one at a time, about 4 % on a chip type never seen, 11.4 % on the shared chip), not yet on live taps.

## How to run it

**For live detection (needs the ESP32 + PN532 plugged in):**
```
python demo/proxima_pay/server.py
```
If the board doesn't enumerate on COM4, set `PROXIMA_PORT` before running, or pick the port in the page.
Open **http://127.0.0.1:5000**. Operator view: **Advanced setup -> Connect reader**, choose **which card** is on the
reader (card_1 to card_6, or "unknown"), then **Start Test**. Merchant view (a shop terminal): **Connect** in the
right panel or on the terminal screen, type the amount (max BHD 900.000), **Charge**.
Only after editing `interface/src`: in `demo/proxima_pay/interface` run `npm install` once, then `npm run build`.
Running the demo itself needs only Python.

One tap does what the collector's blocks did (`collection/collect_session.py`, section 7c): restart the card,
then pairs of SELECT PPSE + SELECT AID back to back - the first 30 good pairs are the baseline, the next 10
are the window that is decided (about 40 pairs, a few seconds). A failed pair restarts the card and the next
pair is not used; 3 failed pairs in a row stop the tap with no decision.

**Condition** (Direct / Software / Network; in the merchant view "Normal tap" / "Simulated relay"): when it is not Direct, **all 40 pairs of the next tap, baseline included**, go through the relay
(the realistic case: the relay is there from the first pair). Two modes: a real network hop to a second device
running `collection/echo_server.py` (dummy bytes only, not a radio relay), or a software-injected delay on the
laptop (not a real relay). The laptop delay replays one recorded real-hop block (60 relayed pairs of a real-hop session, from another card than the one on the reader) in the order it happened, starting at a random pair 0-20, the same way the notebook's stress test replays them (Step 8.10). Delays above 100 ms are cut to 100 ms and counted in the result (`relay_trace.capped_commands`). These sessions are in the models' training data, so a laptop-relay tap shows the page working, not accuracy. (Changed 20 Nov 2026: before, each command drew a delay at random from all sessions pooled, which overstated the jitter; the steady-delay option was removed.)

If `server.py` is not running, or the reader is not connected, the page says so and refuses to tap.

**Firmware and OLED.** The app works with the research firmware `04_reader_firmware` (no OLED; results only on the
page) and with the demo firmware `06_oled_display` (OLED). On **Connect reader** it checks the READY line (it refuses
anything but the `patched2` PN532 library, because the frozen parameters fit only that timing) and asks the board which
firmware it is. With 06 the OLED shows MEASURING while a tap is measured, then the same outcome as the page
(GENUINE / SUSPECTED relay timing / VERIFY PIN) or NO RESULT when no decision was made. OLED commands are only sent
before the card restart and after the last timed exchange, never during one. Step-by-step setup, upload and rollback:
`HARDWARE_TEST.md`. The frozen parameters were measured with firmware 04 and no OLED; whether the OLED setup shifts the
timing has not been measured (`HARDWARE_TEST.md` step 5).

**Without hardware:** the **Preview** switch runs the page on made-up illustrative numbers (no reader, no detector).
Its runs are labelled PREVIEW everywhere and are never evidence. The design's "Recorded Datasets" page showed invented
example rows; it now only points to where the real records are.

## The four outcomes

- **GENUINE**: no model fired and the window sits on this card's per-card regression-residual.
- **SUSPECTED RELAY**: a check of the OR-ensemble fired, or the per-card regression-residual check fired (window above the card's
  line, or - the V2 rule - the AID-PPSE gap below the card's enrolled range). A timing classification, not proof.
- **GENUINE, card not profiled** (internal verdict NO_RELAY_SIGNS): the card has no usable line (an unknown card, or card_6, whose per-card check always abstains), and the
  OR-ensemble and both gates are clean. Page and OLED show GENUINE (since 23 Nov 2026; before that "TIMING CHECK PASSED" / "PASSED").
  Only the three generic checks ran, so a relay already running from the first pair cannot be seen without the line.
- **VERIFY PIN** (UNCERTAIN): the per-card regression-residual layer could not judge (gap above the card's enrolled range) and
  no model fired, or the baseline jumped partway through the 30 pairs (gate 1) and no model fired.
  The models still run on such a tap: if any of them fires the verdict is SUSPECTED RELAY. Only a failed
  command (gate 0) gives no decision ("Card read error", try again).
  It is never treated as safe. Entering a PIN is not implemented (no PIN command is ever sent, project rule).

## What is the live app, and what is frozen V2

Per-card regression-residual detector (offline, `research/card_regression/frozen/frozen_detector_v2.py`) and the live app make the same
decision from the same 30 + 10 pairs - `detector/test_card_regression_detector.py` checks the module against the frozen
code and against the saved validation decisions. The live app adds three things the offline V2 never had:
1. the operator states which card is on the reader (the per-card regression-residuals are per card; the reader does not read the
   card number, and several test cards share an AID);
2. the enrollment changepoint check (Appendix AG) can reject a baseline whose timing jumps halfway - then no
   decision is made at all;
3. only the first 10-pair window after the baseline is decided (the offline scorer used every window);
4. for a card with no usable per-card regression-residual (`unknown`, or card_6) an **exploratory cold-start card assessment** is added
   next to the official verdict, in the field `cold_start_check` (`detector/cold_start_check.py`,
   trial log Appendix AQ). It never changes the official verdict or the OLED word. Its outcomes:
   - RELAY: official V2 itself said RELAY;
   - SUSPICIOUS TIMING: the window's PPSE times jitter more than 2.10 ms SD (the 98th percentile of the calibration windows, not a
     measured false-alarm rate), with or without a baseline jump;
   - NO ANOMALY OBSERVED: 40 good pairs, stable baseline, no check fired. Not proof that the card is genuine;
   - INCONCLUSIVE: too few good pairs, or the baseline jumped and the jitter does not back up a relay.

   The field also carries every check (measured value, limit, fired or not, available or not), the official V2
   status (decided / withheld / not reached), measurement quality, reasons and limitations. For enrolled cards 1-5 it says `"applied": false`.

## Why the card needs a consistent tap position - and the actual fix: a Lego stop, not your hand

Every tap should present the card at roughly the same distance and angle - not because the
demo is being faked, but because that is the actual, measured limit of the detector: distance alone shifts
timing by about 0.85 ms/mm, and careless re-placement by hand adds about 1-2 ms of noise on its own, even
with zero relay involved (`docs/archive/04_findings_report.md`, sections 7 and 9 - measured before any
modelling work started, not discovered late). A real network hop is typically 10 ms or more, so that noise
does not hide a real attack; it only becomes a problem when the card is positioned freehand with no physical
reference.

**Do not hold the card by hand and aim it.** Build a small Lego stop: a back wall plus two side guides, so
the card rests against the same physical point every time, at **11 mm** - the distance the findings report
identified as the best common spot ("All five cards are quiet there"). This is not a new idea for this demo;
it is the exact mechanical-stop technique the original dataset was collected with, already found *more*
repeatable than hand placement (std 0.3-0.4 ms vs 0.8-1.0 ms, same report). Use it for every tap - the baseline and the taps being compared against it need to come from the same physical
setup, not just "roughly the same by eye."

This is also not artificial dressed up as a demo trick - it mirrors how a real POS terminal's shell works:
the antenna sits right under a flat surface, so a real tap is distance-bounded by the housing itself, not by
the user's aim. A bare PN532 dev board has no such shell; the Lego stop is standing in for the part of a real
terminal this prototype doesn't have on its own. If the card is presented inconsistently with no such
reference, the detector will flag the position change itself, with or without a relay - which is an honest,
already-documented finding (see "Honesty notes" below and `docs/trial_log.md` Appendix T), not a bug to hide.

## Fast mode (20 pairs, optional)

A tick box in the route settings ("Fast mode (10 + 10 pairs)") makes the tap use 10 baseline pairs and 10 window pairs instead of 30 + 10, about half the time. It is for comparing the real tap time on the hardware; the validated design is still 30 + 10.

- Only the two random forest models and the standard-deviation rule decide. They are in `models/fast_mode/` (trained on all six cards with the same code, limits from leave-one-card-out scores; hash checked like the others).
- The per-card check was frozen and tested only with the 30 + 10 tap, so it is not **run**: fast mode uses 3 of the 4 voting checks. A clean fast tap reads GENUINE (internal NO_RELAY_SIGNS: the per-card check did not run).
- Fast mode was checked on existing data only (notebook Step 8.7, and Section 13: the method retrained with cards held out, nested limits, first window only: 1.0 % false alarms, 77.9 % early-onset detection, 3.5 % false alarms with the shared chip held out; development data; the saved fast-mode files were not scored); it has not been tested live. The demo opens on Full 30 + 10, the design every thesis result uses.
- The baseline gate uses 5 + 5 pairs and trips on about 4 % of genuine baselines (about 2 % with 30 pairs), so "try again" will be a little more common.
- Not validated live. The numbers behind it are development data only (`docs/trial_log.md`, Appendix AV).

## Honesty notes

- A timing classification is not cryptographic card authentication. "Suspected relay" means the timing
  pattern looked like a relay to this detector; it is not proof.
- The frozen parameters (`research/card_regression/frozen/frozen_params.json`) are hash-checked at start-up;
  the server refuses to run on a changed file. Nothing was tuned on the validation data.
- Measured results and their limits are in `docs/trial_log.md` Appendices AK and AL and in
  `docs/relay_detection.ipynb`. The validation used a laptop network hop, not a radio relay; small (2-5 ms)
  relays were only tested with injected delays; V2's possible false alarms on genuine taps below a card's
  enrolled gap range are not well tested.
- `docs/system_architecture.docx` still describes the EARLIER layered pipeline (forest + jitter fallback).

## Safety

Demo only: expired test cards, no real payment network, no money, no card numbers stored anywhere (cards are
shown only as card_1 .. card_6). `server.py` never sends a VERIFY PIN or GENERATE AC command - only
SELECT PPSE and SELECT AID, inside the firmware allow-list (SELECT and GPO only).

Relay type in the page (laptop relay): Wi-Fi relay (recorded delays, in order), Hotspot relay (recorded delays, in order) and Custom median (recorded shape: the chosen median plus how far each recorded value is from its block median, still in order). The delays come from real-hop sessions recorded on my own home Wi-Fi and phone hotspot (dummy bytes, development data, capped at 100 ms). They are real network delays, not a real NFC relay between two phones.

Detector panel: every check has its own row and a tag. ML MODEL = a trained random forest (pair-level random forest model, window-level random forest model, files `models/pair_rf_model.joblib` and `models/window_rf_model.joblib`). RULE = a fixed formula with a limit (standard-deviation rule, per-card regression-residual check). The robust z-score rule is shown in the evidence table as SHOWN, NOT VOTING.
