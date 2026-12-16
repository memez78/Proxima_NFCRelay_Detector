# The real decision-maker behind the dashboard. Plain HTML/JS cannot talk to a USB serial port on its own,
# so this small local server does it, and the dashboard calls it over fetch().
#
# Detector (docs/trial_log.md Appendices AL, AU and AY): the hybrid detector. A tap is RELAY if the per-card regression-residual check
# says RELAY (detector/card_regression_detector.py, the same file the tests and the notebook use) OR if the
# OR-ensemble says RELAY (detector/ensemble_detector.py: pair-level RF model, window-level RF model, standard-deviation rule; models in models/, hash checked).
# The robust z-score rule is still worked out inside the frozen per-card code and shown, but since 10 Nov 2026 it does not vote
# (Appendix AY: on development data it only added false alarms once the pair-level RF model is there).
# Otherwise the verdict of the per-card check stands (GENUINE, or UNCERTAIN for a cold-start card or a gap outside the range).
# The earlier variant is computed on the SAME window only as a comparison and never decides.
#
# How one tap is measured, copied from the collector's blocks (collection/collect_session.py, section 7c),
# because that is how the frozen parameters and the block_clean / block_poisoned results were measured:
#   restart the card, then pairs of SELECT PPSE + SELECT AID back to back; a failed pair restarts the card
#   and the next pair is not used; 3 failed pairs in a row stops the tap.
#   The first 30 good pairs are the baseline, the next 10 are the window that is decided.
# The relay switch decides whether ALL 40 pairs go through the relay (relay from the first pair) or none.
#
# Live-only additions, NOT part of the frozen offline V2 (listed in Appendix AL):
#   - the operator says which card is on the reader (the frozen lines are per card; no PAN is used);
#   - the enrollment changepoint check (Appendix AG) can reject a baseline before any decision is made;
#   - only the FIRST 10-pair window after the baseline is decided (the offline scorer used every window);
#   - for a card with no usable per-card regression-residual (unknown, card_6) an EXPLORATORY cold-start card assessment is added next to the
#     official verdict (detector/cold_start_check.py, Appendix AQ). It never changes the V2 verdict or the OLED.
#
# Firmware: works with reader_firmware (research, no OLED) and oled_display (demo, OLED). /connect finds out
# which one is running and only sends OLED commands to 06; OLED commands are sent only BETWEEN timed exchanges.
# Fixes of 2026-10-29 (Appendix AM): replies matched by request id, patched2 library required, errors as JSON.
#
# Run it on your own laptop, then open http://127.0.0.1:5000:   python demo/proxima_pay/server.py

import os
import sys
import glob
import socket
import threading
import time
from datetime import datetime
import numpy as np
import pandas as pd
import serial
import serial.tools.list_ports
from flask import Flask, request, jsonify, send_from_directory

demo_folder = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.join(demo_folder, "..", "..")
sys.path.insert(0, os.path.join(project_root, "detector"))
import card_regression_detector as gapline
import cold_start_check
import ensemble_detector

# ---- settings (must match collection/collect_session.py) ----------------------------------------------------
PORT = os.environ.get("PROXIMA_PORT", "COM4")
BAUD = 921600
SELECT_PPSE_HEX = "00A404000E325041592E5359532E444446303100"
REAL_HOP_PORT = 5001
HOP_WARMUP_ROUND_TRIPS = 10                      # collect_session.py warms the connection up with 10 (line 121)
UNKNOWN_CARD_ACTION = "approve_pin_advised"      # an unknown card where no check fired (shown as GENUINE): contactless allowed, chip and PIN advised for high-value payments
DEFAULT_LAPTOP_RELAY_MS = 10                     # the median extra delay of the custom laptop relay
MAX_LAPTOP_RELAY_MS = 100                        # same upper end as the collector's delays; longer recorded spikes are cut to this
LAST_START_PAIR = 20                             # a tap starts at pair 0-20 of a 60-pair recorded block, so 40 pairs fit without wrapping
FAILED_PAIRS_IN_A_ROW_LIMIT = 3                  # collect_session.py stops a block after 3
MAX_PAIR_ATTEMPTS = 80                           # give up on a tap that keeps failing
REQUIRED_LIBRARY = "patched2"                    # the frozen parameters were fitted on patched2 timing only
# longest wait for each kind of reply, in seconds. ACT and REACT can block on the ESP32 while the PN532 looks for a card
# (inListPassiveTarget waits up to 30 s in PN532.cpp); one serial readline still times out after 3 s, so we keep reading.
REPLY_DEADLINE_S = {"C": 5.0, "ACT": 15.0, "REACT": 25.0, "V": 5.0}
# card ids the operator can pick: the six cards with frozen parameters, or "unknown" (gap layer abstains)
CARD_CHOICES = ["card_1", "card_2", "card_3", "card_4", "card_5", "card_6", "unknown"]
# fast mode: 10 baseline + 10 window pairs. The per-card check was frozen and tested only with the 30 + 10 tap, so it is not run
FAST_BASELINE_PAIRS = 10
FAST_MODE_REASON = "fast mode: the per-card check was frozen and tested only with the 30 + 10 tap"
# the reasons the per-card check gives when a card has no usable line (unknown card, card_6 which was marked timing-unprotected), plus fast mode
NO_LINE_REASONS = ("card has no per-card line (unknown card)", "card marked timing-unprotected at freeze time", FAST_MODE_REASON)
# enrollment changepoint check (Appendix AG): a live-only safety gate on the baseline, not part of frozen V2
ENROLL_POPULATION_NOISE_MS = 0.439
ENROLL_CHANGEPOINT_THRESHOLD = 3.0
# ---------------------------------------------------------------------------------------------------------------

# the laptop relay replays a real recorded network hop, one delay per command, IN THE ORDER IT HAPPENED.
# The recordings are the 60-pair relayed blocks of the real-hop sessions (mode block_poisoned), the same blocks the
# notebook's stress test replays (Step 8.10). Each block stays separate: pooling all sessions and drawing at random
# mixed different delay levels and made the demo relay much easier to catch than a real one (notebook cell 31).
# These sessions are in the data the saved models were trained on, so a replayed tap shows the page working, not accuracy.
recorded_rows = pd.read_csv(os.path.join(project_root, "data", "proxima_timing_dataset.csv"),
                            usecols=["session_id", "card_id", "hop_us", "delay_ms", "data_set", "mode", "pair_index", "command", "ok"], low_memory=False)
recorded_rows = recorded_rows[(recorded_rows.delay_ms == -1) & (recorded_rows["mode"] == "block_poisoned") & (recorded_rows.ok == 1)]
recorded_rows = recorded_rows[recorded_rows.data_set.isin(["real hop wifi", "real hop hotspot"])]
recorded_rows = recorded_rows.assign(command_order=(recorded_rows.command == "AID").astype(int))   # PPSE first, then AID, in each pair
relay_blocks = {"wifi": [], "hotspot": []}
for (data_set, session_id), block in recorded_rows.groupby(["data_set", "session_id"]):
    block = block.sort_values(["pair_index", "command_order"])
    if len(block) != 120:
        continue   # skip the 2 blocks with a failed reading, so every replayed block is one unbroken stretch in time
    network = "wifi" if data_set == "real hop wifi" else "hotspot"
    relay_blocks[network].append({"card_id": str(block.card_id.iloc[0]), "network": network,
                                  "hop_ms": (block.hop_us.to_numpy(dtype=float) / 1000).tolist()})


def pick_relay_trace(card_id):
    """Chooses one recorded block for this tap and returns (trace_ms, block). The block comes from another card than the
    one on the reader (like Step 8.10); the tap starts at a random pair 0-20 and then steps through it in order."""
    if state["relay_profile"] in relay_blocks:
        blocks = relay_blocks[state["relay_profile"]]
    else:
        blocks = relay_blocks["wifi"] + relay_blocks["hotspot"]   # custom mode keeps the shape of any recorded hop
    other_card_blocks = [block for block in blocks if block["card_id"] != card_id]
    block = other_card_blocks[np.random.randint(len(other_card_blocks))] if other_card_blocks else blocks[np.random.randint(len(blocks))]
    start_pair = np.random.randint(0, LAST_START_PAIR + 1)
    trace_ms = np.array(block["hop_ms"][start_pair * 2:] + block["hop_ms"][:start_pair * 2])   # wraps inside the same block only
    if state["relay_profile"] not in relay_blocks:
        # custom: the chosen median plus how far each recorded value is from its block's median, still in order
        trace_ms = state["relay_delay_ms"] + (trace_ms - np.median(block["hop_ms"]))
    return np.clip(trace_ms, 0, None), block


frozen_params = gapline.load_frozen_params()     # refuses to start if the parameter file was changed
ensemble = ensemble_detector.load()              # refuses to start if a model file does not match models/ensemble_config.json
# the 10 + 10 pair models of fast mode (same training, shorter baseline); also hash checked
fast_mode_folder = os.path.join(project_root, "models", "fast_mode")
fast_ensemble = None
if os.path.exists(os.path.join(fast_mode_folder, "ensemble_config.json")):
    fast_ensemble = ensemble_detector.load(fast_mode_folder)

# the web page is the built React interface (interface/dist, made with "npm run build" in interface/)
interface_folder = os.path.join(demo_folder, "interface", "dist")
app = Flask(__name__, static_folder=interface_folder, static_url_path="")
serial_lock = threading.Lock()                   # only one tap or connect may use the serial port at a time

# live, in-memory demo state - reset every time the server restarts, nothing written to the research data
state = {
    "ser": None, "hardware_connected": False, "select_aid_hex": None, "last_aid_hex": None,
    "card_id": None, "ppse_reply_len": 60,
    "relay_on": False, "relay_mode": "real_hop", "relay_delay_ms": DEFAULT_LAPTOP_RELAY_MS, "relay_profile": "custom", "hop_connection": None,
    "relay_trace_ms": None, "trace_position": 0, "capped_commands": 0, "relay_block": None,   # the recorded block replayed on this tap
    "progress": {"baseline_done": 0, "baseline_total": gapline.BASELINE_PAIRS,
                 "window_done": 0, "window_total": gapline.WINDOW_PAIRS, "in_progress": False},
    "aid_le": False,
    "library": None,             # from the READY line, e.g. "patched2"
    "firmware": None,            # "06_oled" (OLED answers V,OK) or "04_reader" (V is unknown to it)
    "oled_extra_screens": False, # True if the OLED firmware knows MEASURING and RETRY (06 of 2026-10-29)
    "request_id": 0,
    "stale_lines_skipped": 0,    # replies that arrived too late for the command they belonged to
}


@app.after_request
def allow_local_browser(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    return response


@app.route("/")
def dashboard():
    if not os.path.exists(os.path.join(interface_folder, "index.html")):
        return "The interface is not built yet: run 'npm install' then 'npm run build' in demo/proxima_pay/interface.", 503
    return send_from_directory(interface_folder, "index.html", max_age=0)


@app.route("/favicon.ico")
def favicon():
    return send_from_directory(interface_folder, "favicon.svg")


def enrollment_changepoint_z(ppse_values_in_order):
    """Appendix AG: jump between the first and second half of the baseline PPSE times (15 + 15 of 30, or 5 + 5 of 10 in fast mode),
    scaled by a FIXED population noise (not the window's own spread)."""
    values = np.asarray(ppse_values_in_order, dtype=float)
    half = len(values) // 2
    gap_ms = abs(np.median(values[half:]) - np.median(values[:half]))
    return gap_ms / ENROLL_POPULATION_NOISE_MS


# hop_wait, real_hop_round_trip and the AID-parsing loop in identify_card() are copies of the code in collection/collect_session.py,
# so the demo times the hop the same way as the training data. They are copies on purpose: collect_session.py is a top-to-bottom
# script that asks questions and opens the COM port as soon as it is imported, so the demo cannot import it.
def hop_wait(delay_ms):
    """Busy-wait for delay_ms. Same busy-wait as collect_session.py's hop_wait, but it does not return the measured wait (the demo does not save it)."""
    start_ns = time.perf_counter_ns()
    end_ns = start_ns + int(delay_ms * 1_000_000)
    while time.perf_counter_ns() < end_ns:
        pass


def real_hop_round_trip(request_len, reply_len):
    """One real network round trip of dummy bytes. No card data goes on the network. Same as collect_session.py, but a failed network raises an error here instead of returning None."""
    packet = request_len.to_bytes(2, "big") + reply_len.to_bytes(2, "big") + bytes(request_len)
    hop = state["hop_connection"]
    hop.sendall(packet)
    received = 0
    while received < reply_len:
        chunk = hop.recv(reply_len - received)
        if not chunk:
            raise RuntimeError("The echo server closed the connection.")
        received += len(chunk)


def read_reply(is_expected, deadline_s):
    """Reads lines until one is the reply we wait for. A line that belongs to an older command (it came too late)
    is skipped and counted. Returns the line, or "" if nothing right came before the deadline. In the normal case
    the first line read is the right one, so this reads exactly one line, like collect_session.py."""
    ser = state["ser"]
    end_time = time.time() + deadline_s
    while time.time() < end_time:
        line = ser.readline().decode(errors="ignore").strip()
        if not line:
            continue
        if is_expected(line):
            return line
        state["stale_lines_skipped"] += 1
    ser.reset_input_buffer()   # nothing right came: drop whatever is left so the next command starts clean
    return ""


def send_card_command(apdu_hex, want_data):
    """Sends C,<id>,<want>,<hex> with a new id and returns the reply line with THAT id ("" if none came)."""
    state["request_id"] += 1
    request_id = state["request_id"]
    state["ser"].write(f"C,{request_id},{1 if want_data else 0},{apdu_hex}\n".encode())
    return read_reply(lambda line: line.startswith(f"R,{request_id},") or line.startswith("ERROR,"), REPLY_DEADLINE_S["C"])


def exchange(apdu_hex, through_relay):
    """One APDU to the card, timed like collect_session.py exchange(): from before the hop to after the
    reader's answer (laptop clock). Returns (ok, time_ms)."""
    half_delay_ms = 0
    t0_ns = time.perf_counter_ns()
    if through_relay and state["relay_mode"] == "real_hop":
        # reply sizes as in collect_session.py: PPSE = the card's real answer length, AID = 80
        reply_len = state["ppse_reply_len"] if apdu_hex == SELECT_PPSE_HEX else 80
        real_hop_round_trip(len(apdu_hex) // 2, reply_len)
    elif through_relay and state["relay_mode"] == "laptop":
        # the next recorded delay, in order (wraps inside the same block if a failed pair made the tap longer)
        delay_ms = float(state["relay_trace_ms"][state["trace_position"] % len(state["relay_trace_ms"])])
        state["trace_position"] += 1
        if delay_ms > MAX_LAPTOP_RELAY_MS:
            state["capped_commands"] += 1   # counted and shown, so the page says how often the cap cut a spike
        half_delay_ms = min(max(delay_ms, 0), MAX_LAPTOP_RELAY_MS) / 2
        hop_wait(half_delay_ms)
    line = send_card_command(apdu_hex, want_data=False)
    if half_delay_ms:
        hop_wait(half_delay_ms)
    t1_ns = time.perf_counter_ns()
    parts = line.split(",")
    ok = len(parts) >= 6 and parts[0] == "R" and parts[2] == "1" and parts[5] == "9000"
    return ok, (t1_ns - t0_ns) / 1e6


def show_on_oled(word):
    """Shows a screen on the OLED firmware (06). Never called during a timed exchange. Firmware 04 has no OLED,
    so nothing is sent to it. An older 06 without MEASURING / RETRY gets READY instead."""
    if state["ser"] is None or state["firmware"] != "06_oled":
        return
    if word in ("MEASURING", "RETRY") and not state["oled_extra_screens"]:
        word = "READY"
    state["ser"].write(f"V,{word}\n".encode())
    read_reply(lambda line: line.startswith("V,") or line.startswith("ERROR,"), REPLY_DEADLINE_S["V"])


def restart_card():
    for _ in range(3):
        state["ser"].write(b"REACT\n")
        if read_reply(lambda line: line.startswith("REACT,"), REPLY_DEADLINE_S["REACT"]) == "REACT,1":
            return True
    return False


@app.route("/ports")
def ports():
    found = [{"device": p.device, "description": p.description} for p in serial.tools.list_ports.comports()]
    return jsonify({"ports": found, "default": PORT})


@app.route("/health")
def health():
    return jsonify({
        "hardware_connected": state["hardware_connected"],
        "card_id": state["card_id"],
        "relay_on": state["relay_on"],
        "relay_mode": state["relay_mode"],
        "relay_delay_ms": state["relay_delay_ms"],
        "hop_connected": state["hop_connection"] is not None,
        "default_port": PORT,
        "detector": "Hybrid detector",
        "fast_mode_available": fast_ensemble is not None,
        "card_choices": CARD_CHOICES,
        "library": state["library"], "firmware": state["firmware"], "oled_extra_screens": state["oled_extra_screens"],
        "stale_lines_skipped": state["stale_lines_skipped"],
    })


def identify_card():
    """Finds the AID of the card on the reader (needed to build SELECT AID). The AID is NOT used as the card
    id for the detector: the operator picks that, because several test cards share an AID.
    Auto-detects card_6's extra Le byte from the real status word 6700."""
    if state["select_aid_hex"] is not None:
        return True, None
    state["ser"].reset_input_buffer()
    activated = False
    for _ in range(40):
        state["ser"].write(b"ACT\n")
        if read_reply(lambda line: line.startswith("ACT,"), REPLY_DEADLINE_S["ACT"]) == "ACT,1":
            activated = True
            break
    if not activated:
        return False, "No card found on the reader. Place the card on the reader and try again."

    parts = send_card_command(SELECT_PPSE_HEX, want_data=True).split(",")
    data = bytes.fromhex(parts[6]) if len(parts) > 6 else b""
    if len(parts) > 4 and parts[4].isdigit() and int(parts[4]) > 0:
        state["ppse_reply_len"] = int(parts[4])   # collect_session.py line 229 does the same
    aid = None
    for i in range(len(data) - 1):
        length = data[i + 1]
        if data[i] == 0x4F and 0 < length <= 16 and i + 2 + length <= len(data):
            aid = data[i + 2:i + 2 + length]
            break
    if aid is None:
        return False, "No AID found in the PPSE answer."
    select_aid_hex = "00A40400" + f"{len(aid):02X}" + aid.hex().upper()

    trial_parts = send_card_command(select_aid_hex, want_data=False).split(",")
    trial_sw = trial_parts[5] if len(trial_parts) > 5 else ""
    if trial_sw == "6700":
        select_aid_hex_with_le = select_aid_hex + "00"
        retry_parts = send_card_command(select_aid_hex_with_le, want_data=False).split(",")
        if len(retry_parts) > 5 and retry_parts[5] == "9000":
            select_aid_hex = select_aid_hex_with_le
            state["aid_le"] = True
    elif trial_sw != "9000":
        restart_card()

    state["select_aid_hex"] = select_aid_hex
    state["last_aid_hex"] = select_aid_hex
    return True, None


@app.route("/connect", methods=["POST"])
def connect():
    if not serial_lock.acquire(blocking=False):
        return jsonify({"ok": False, "error": "The reader is busy with a tap - wait for it to finish."}), 409
    try:
        body = request.get_json(silent=True) or {}
        port = body.get("port", PORT)
        if state["ser"] is not None:
            try:
                state["ser"].close()
            except Exception:
                pass
            state["ser"] = None
        state.update({"hardware_connected": False, "library": None, "firmware": None, "oled_extra_screens": False})
        try:
            ser = serial.Serial(port, BAUD, timeout=3)
            ser.setDTR(False); ser.setRTS(True); time.sleep(0.1); ser.setRTS(False)   # reset the ESP32
            library = None
            boot_errors = []
            start_wait = time.time()
            while library is None and time.time() - start_wait < 8:
                line = ser.readline().decode(errors="ignore").strip()
                if "READY," in line:
                    library = line.split("READY,")[1].strip()
                elif line.startswith("ERROR,"):
                    boot_errors.append(line)   # e.g. ERROR,OLED not found / ERROR,PN532 not found
            if library is None:
                ser.close()
                reason = "; ".join(boot_errors) if boot_errors else "no READY line within 8 seconds"
                return jsonify({"ok": False, "error": f"The board did not start: {reason}."}), 503
            if library != REQUIRED_LIBRARY:
                ser.close()
                return jsonify({"ok": False, "error": f"The firmware was built with the '{library}' PN532 library, not "
                                f"'{REQUIRED_LIBRARY}'. The frozen V2 parameters only fit patched2 timing - rebuild the "
                                f"firmware with the patched2 library (HARDWARE_TEST.md)."}), 503
            state["ser"] = ser
            state["library"] = library

            # which firmware is this? 06 answers V,OK to its own words; 04 answers ERROR,unknown request
            ser.write(b"V,MEASURING\n")
            probe = read_reply(lambda line: line.startswith("V,") or line.startswith("ERROR,"), REPLY_DEADLINE_S["V"])
            if probe == "V,OK":
                state.update({"firmware": "06_oled", "oled_extra_screens": True})
            elif probe == "V,ERROR":
                state.update({"firmware": "06_oled", "oled_extra_screens": False})   # older 06: no MEASURING screen
            else:
                state["firmware"] = "04_reader"
            show_on_oled("READY")

            state["hardware_connected"] = True
            state["select_aid_hex"] = None   # the card is identified again on the next tap
            return jsonify({"ok": True, "library": library, "firmware": state["firmware"],
                            "oled_extra_screens": state["oled_extra_screens"]})
        except Exception as error:
            state["hardware_connected"] = False
            return jsonify({"ok": False, "error": str(error)}), 503
    finally:
        serial_lock.release()


@app.route("/connect_hop", methods=["POST"])
def connect_hop():
    body = request.get_json(silent=True) or {}
    ip = body.get("ip", "")
    try:
        hop = socket.create_connection((ip, REAL_HOP_PORT), timeout=5)
        hop.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        state["hop_connection"] = hop
        # the first packets of a connection are slow; collect_session.py sends 10 unrecorded round trips first
        for _ in range(HOP_WARMUP_ROUND_TRIPS):
            real_hop_round_trip(20, 60)
        return jsonify({"ok": True})
    except Exception as error:
        state["hop_connection"] = None
        return jsonify({"ok": False, "error": str(error)}), 503


@app.route("/relay", methods=["POST"])
def relay():
    # "real_hop": a real network round trip to a second device (echo_server.py), dummy bytes only.
    # "laptop": a software-injected delay on this machine (same mechanism as the injected-delay data).
    body = request.get_json(silent=True) or {}
    wants_on = bool(body.get("on", False))
    mode = body.get("mode", state["relay_mode"])
    if mode not in ("real_hop", "laptop"):
        return jsonify({"ok": False, "error": "mode must be real_hop or laptop"}), 400
    if wants_on and mode == "real_hop" and state["hop_connection"] is None:
        return jsonify({"ok": False, "error": "No real-hop connection yet; call /connect_hop first."}), 400
    if mode == "laptop":
        profile = body.get("profile", "custom")
        if profile != "custom" and profile not in relay_blocks:
            return jsonify({"ok": False, "error": "profile must be custom, wifi or hotspot."}), 400
        state["relay_profile"] = profile
        delay_ms = float(body.get("delay_ms", state["relay_delay_ms"]))
        if delay_ms <= 0:
            return jsonify({"ok": False, "error": "delay_ms must be positive."}), 400
        state["relay_delay_ms"] = delay_ms
    state["relay_mode"] = mode
    state["relay_on"] = wants_on
    return jsonify({"ok": True, "relay_on": state["relay_on"], "relay_mode": state["relay_mode"],
                    "relay_delay_ms": state["relay_delay_ms"] if mode == "laptop" else None})


@app.route("/progress")
def progress():
    # read-only, polled by the browser while /tap is running (never touches the serial port)
    return jsonify(state["progress"])


@app.route("/reset", methods=["POST"])
def reset():
    # forget the card on the reader, so the next tap identifies it again (use before swapping cards)
    state["card_id"] = None
    state["select_aid_hex"] = None
    state["aid_le"] = False
    return jsonify({"ok": True})


def collect_pairs(how_many, through_relay):
    """Collects good (ppse_ms, aid_ms) pairs back to back, like collect_session.py blocks: after a failed pair
    the card is restarted and the NEXT pair is not used (after_recovery); 3 failed pairs in a row stops.
    Returns (pairs, error_message)."""
    good_pairs = []
    failed_in_a_row = 0
    skip_next_pair = False
    attempts = 0
    while len(good_pairs) < how_many:
        attempts += 1
        if attempts > MAX_PAIR_ATTEMPTS:
            return good_pairs, "Too many failed readings - lift the card, place it flat and try again."
        ppse_ok, ppse_ms = exchange(SELECT_PPSE_HEX, through_relay)
        aid_ok, aid_ms = exchange(state["select_aid_hex"], through_relay)   # both commands always sent, as the collector does
        if ppse_ok and aid_ok:
            failed_in_a_row = 0
            if not skip_next_pair:
                good_pairs.append((ppse_ms, aid_ms))
                done = len(good_pairs)
                baseline_total = state["progress"]["baseline_total"]   # 30, or 10 in fast mode
                state["progress"]["baseline_done"] = min(done, baseline_total)
                state["progress"]["window_done"] = max(0, done - baseline_total)
            skip_next_pair = False
        else:
            failed_in_a_row += 1
            if failed_in_a_row >= FAILED_PAIRS_IN_A_ROW_LIMIT:
                return good_pairs, "3 failed readings in a row - lift the card, place it flat and try again."
            if not restart_card():
                return good_pairs, "The card was lost and not found again."
            skip_next_pair = True
    return good_pairs, None


def no_decision(message, status_code, **extra):
    # every tap that ends without a verdict: the OLED shows NO RESULT, so it never keeps an old verdict
    try:
        show_on_oled("RETRY")
    except Exception:
        pass
    return jsonify({"ok": False, "error": message, **extra}), status_code


@app.route("/tap", methods=["POST"])
def tap():
    if not state["hardware_connected"]:
        return jsonify({"ok": False, "error": "Not connected to the reader yet."}), 503
    body = request.get_json(silent=True) or {}
    card_id = body.get("card_id", "")
    if card_id not in CARD_CHOICES:
        return jsonify({"ok": False, "error": f"card_id must be one of {CARD_CHOICES}"}), 400
    if state["relay_on"] and state["relay_mode"] == "real_hop" and state["hop_connection"] is None:
        return jsonify({"ok": False, "error": "The relay switch is ON (real hop) but the hop connection is gone - "
                        "reconnect the echo server or turn the relay off."}), 503
    if not serial_lock.acquire(blocking=False):
        return jsonify({"ok": False, "error": "A tap is already running - wait for it to finish."}), 409
    fast_mode = bool(body.get("fast", False))
    if fast_mode and fast_ensemble is None:
        serial_lock.release()
        return jsonify({"ok": False, "error": "Fast mode needs the models in models/fast_mode, which are missing."}), 503
    try:
        return run_tap(card_id, fast_mode)   # the lock is held until the verdict is on the OLED
    finally:
        serial_lock.release()


def judge_pairs(card_id, pairs, fast_mode, baseline_total):
    # everything that turns the measured pairs into a verdict. A live tap and a replay of a recorded session both use it,
    # so a replay is judged exactly like a tap. (Moved out of run_tap on 2026-11-17; the lines are unchanged.)
    baseline_pairs = pairs[:baseline_total]
    window_pairs = pairs[baseline_total:]

    # live-only safety gate (not part of frozen V2): a baseline whose timing jumps halfway is not trusted
    changepoint_z = float(enrollment_changepoint_z([ppse_ms for ppse_ms, _ in baseline_pairs]))
    baseline_jump = changepoint_z > ENROLL_CHANGEPOINT_THRESHOLD   # gate 1: a baseline that jumps halfway is not trusted, but the models still run

    lookup_id = card_id if card_id != "unknown" else "unknown_card"   # not in frozen_params -> gap layer abstains
    if fast_mode:
        # the per-card check and the extra assessment are frozen for 30 + 10 pairs: not run, only the 10 + 10 models decide
        baseline_array, window_array = np.asarray(baseline_pairs, dtype=float), np.asarray(window_pairs, dtype=float)
        not_run = {"decision": "UNCERTAIN", "card_id": lookup_id, "same_session_fired": False, "z_same": None, "same_session_threshold": None,
                   "gap_state": "abstain", "gap_reason": FAST_MODE_REASON, "z_gap": None, "gap_threshold": None,
                   "window_ppse_ms": float(np.median(window_array[:, 0])), "window_aid_ms": float(np.median(window_array[:, 1])),
                   "window_gap_ms": float(np.median(window_array[:, 1] - window_array[:, 0])),
                   "baseline_ppse_ms": float(np.median(baseline_array[:, 0])), "baseline_aid_ms": float(np.median(baseline_array[:, 1])),
                   "gap_lo_ms": None, "gap_hi_ms": None}
        official, comparison = {**not_run, "version": "V2"}, {**not_run, "version": "V1"}
        extra_assessment = {"applied": False, "card_id": card_id, "reason": "Fast mode: only the 10 + 10 pair models decide."}
        ensemble_result = ensemble_detector.score(fast_ensemble, baseline_pairs, window_pairs)
    else:
        # the extra assessment (cold-start card only): exploratory, computed from the same 40 pairs, never changes the verdict
        extra_assessment = cold_start_check.assess(frozen_params, card_id, pairs, changepoint_z, ENROLL_CHANGEPOINT_THRESHOLD)
        official = gapline.decide(frozen_params, lookup_id, baseline_pairs, window_pairs, "V2")
        comparison = gapline.decide(frozen_params, lookup_id, baseline_pairs, window_pairs, "V1")
        ensemble_result = ensemble_detector.score(ensemble, baseline_pairs, window_pairs)
    # the hybrid detector: RELAY from the per-card check or the OR-ensemble is RELAY.
    # only the per-card part (gap_state) votes; the z-score rule inside decide() is shown but does not vote (Appendix AY)
    if official["gap_state"] == "relay" or ensemble_result["any_fired"]:
        final_verdict = "RELAY"
    elif official["gap_state"] == "abstain":
        final_verdict = "UNCERTAIN"
    else:
        final_verdict = "GENUINE"
    if baseline_jump and final_verdict != "RELAY":
        final_verdict = "UNCERTAIN"   # unstable baseline and no model fired: no approval, chip and PIN
    # an unknown card whose relay checks are all clean keeps its own internal outcome (no card history); every screen shows it as GENUINE
    elif final_verdict == "UNCERTAIN" and official["gap_reason"] in NO_LINE_REASONS:
        final_verdict = "NO_RELAY_SIGNS"
    return final_verdict, official, comparison, ensemble_result, extra_assessment, changepoint_z, baseline_jump, baseline_pairs, window_pairs


def run_tap(card_id, fast_mode=False):
    # the relay switch is read ONCE, so all pairs of this tap (40, or 20 in fast mode) are relayed or none are
    through_relay = state["relay_on"]
    baseline_total = FAST_BASELINE_PAIRS if fast_mode else gapline.BASELINE_PAIRS
    state["progress"] = {"baseline_done": 0, "baseline_total": baseline_total,
                         "window_done": 0, "window_total": gapline.WINDOW_PAIRS, "in_progress": True}
    try:
        show_on_oled("MEASURING")   # before the card restart, so it is outside every timed exchange
        identified, id_error = identify_card()
        if not identified:
            return no_decision(id_error, 503)
        state["card_id"] = card_id
        if through_relay and state["relay_mode"] == "laptop":
            state["relay_trace_ms"], state["relay_block"] = pick_relay_trace(card_id)
            state["trace_position"] = 0
            state["capped_commands"] = 0
        if not restart_card():   # the collector restarts the card before each block
            return no_decision("No card found when starting the tap.", 503)
        pairs, collect_error = collect_pairs(baseline_total + gapline.WINDOW_PAIRS, through_relay)
    except serial.SerialException as error:
        state["hardware_connected"] = False
        return no_decision(f"The reader stopped answering ({error}). Check the USB cable, then Connect reader again.", 503)
    except (OSError, RuntimeError) as error:
        if through_relay and state["relay_mode"] == "real_hop":
            state["hop_connection"] = None
            return no_decision(f"The real network hop failed ({error}). Reconnect the echo server or turn the relay off.", 503)
        return no_decision(f"Unexpected error during the tap: {error}", 503)
    finally:
        state["progress"]["in_progress"] = False
    if collect_error:
        # no official verdict; the extra assessment says INCONCLUSIVE and shows what was measured (cold-start card only)
        partial_changepoint_z = (float(enrollment_changepoint_z([ppse_ms for ppse_ms, _ in pairs[:baseline_total]]))
                                 if len(pairs) >= baseline_total else None)
        if fast_mode:
            return no_decision(collect_error, 503, pairs_collected=len(pairs))   # the extra assessment is built for 30 + 10 pairs
        return no_decision(collect_error, 503, pairs_collected=len(pairs),
                           cold_start_check=cold_start_check.assess(frozen_params, card_id, pairs, partial_changepoint_z,
                                                                              ENROLL_CHANGEPOINT_THRESHOLD))

    final_verdict, official, comparison, ensemble_result, extra_assessment, changepoint_z, baseline_jump, baseline_pairs, window_pairs = judge_pairs(card_id, pairs, fast_mode, baseline_total)

    # what the tap really did, written in the log and shown on the page
    if through_relay and state["relay_mode"] == "laptop":
        injected_delay_ms = state["relay_delay_ms"]
        relay_mode_used = "laptop_" + state["relay_profile"] if state["relay_profile"] != "custom" else "laptop"
    elif through_relay:
        injected_delay_ms = None
        relay_mode_used = state["relay_mode"]   # real_hop
    else:
        injected_delay_ms = None
        relay_mode_used = None

    result = {
        "ok": True, "detector": "Hybrid detector (fast mode)" if fast_mode else "Hybrid detector", "fast_mode": fast_mode, "verdict": final_verdict,
        "v2": official, "v1_comparison_only": comparison, "ensemble": ensemble_result,
        "cold_start_check": extra_assessment,
        "terminal_action": UNKNOWN_CARD_ACTION if final_verdict == "NO_RELAY_SIGNS" else None,
        "card_id": card_id, "changepoint_z": round(changepoint_z, 2), "baseline_jump": bool(baseline_jump),
        "pairs_used": {"baseline": len(baseline_pairs), "window": len(window_pairs)},
        # the 40 measured pairs, in order, for the timing chart on the page
        "pairs": [{"ppse_ms": round(ppse_ms, 3), "aid_ms": round(aid_ms, 3)} for ppse_ms, aid_ms in pairs],
        "firmware": state["firmware"], "library": state["library"],
        # what was actually done on this tap (the ground truth the demo can check the verdict against)
        "relay_routed": through_relay,
        "relay_mode": relay_mode_used,
        "injected_delay_ms": injected_delay_ms,
        # laptop relay only: which recorded block was replayed and how many delays the 100 ms cap cut
        "relay_trace": ({"network": state["relay_block"]["network"], "recorded_card": state["relay_block"]["card_id"],
                         "capped_commands": state["capped_commands"], "cap_ms": MAX_LAPTOP_RELAY_MS}
                        if through_relay and state["relay_mode"] == "laptop" else None),
    }
    # a clean tap on a card with no profile is shown as GENUINE too (owner decision 23 Nov: one word for "no check fired")
    show_on_oled("GENUINE" if result["verdict"] == "NO_RELAY_SIGNS" else result["verdict"])
    log_demo_tap(result)
    return jsonify(result)


# ---- replay of recorded sessions: no reader, nothing is measured now ---------------------------------------
# The recorded pairs go through judge_pairs(), the same function a live tap uses, so the verdict is the detector's own.
# The windows are built like the frozen scorer builds them (steady pairs; baseline = the card's first 30 genuine pairs;
# a genuine window = the next 10 genuine pairs; a relay window = the first 10 recorded real-hop pairs).
# Only the two validation folders are used. They are also in the data the saved models were trained on
# (notebook cells 3, 9, 54), so a replay shows the page working, not how accurate the detector is.
REPLAY_FOLDERS = {"validation_wifi_2026_11": "Wi-Fi relay (replayed real-hop delays)", "validation_hotspot_2026_11": "Hotspot relay (replayed real-hop delays)"}
replay_sessions = {}


def load_replay_sessions():
    if replay_sessions:
        return
    for folder, relay_name in REPLAY_FOLDERS.items():
        for path in sorted(glob.glob(os.path.join(project_root, "data", "test_only", folder, "session_*.csv"))):
            if "_partial" in path:
                continue
            recorded = pd.read_csv(path, dtype={"session_id": str})
            steady = recorded[(recorded.ok == 1) & (recorded.warmup == 0) & (recorded.after_recovery == 0) & (recorded["mode"] == "steady")].drop_duplicates(["pair_index", "command"])
            ppse_rows = steady[steady.command == "PPSE"].set_index("pair_index")
            aid_rows = steady[steady.command == "AID"].set_index("pair_index")
            pair_table = pd.DataFrame({"p": ppse_rows.rtt_total_us / 1000, "a": aid_rows.rtt_total_us / 1000, "delay": ppse_rows.delay_ms}).dropna().sort_index()
            genuine_pairs = pair_table[pair_table.delay == 0]
            relay_pairs = pair_table[pair_table.delay < 0]
            if len(genuine_pairs) < 40:
                continue
            card_id = str(recorded.card_id.iloc[0])
            session_id = str(recorded.session_id.iloc[0])
            baseline = genuine_pairs.iloc[:30]
            windows = [("genuine", "Recorded genuine tap", genuine_pairs.iloc[30:40])]
            if len(relay_pairs) >= 10:
                windows.append(("relay", "Recorded " + relay_name, relay_pairs.iloc[:10]))
            for truth, label, window in windows:
                replay_id = f"{folder}/{session_id}/{truth}"
                replay_sessions[replay_id] = {"id": replay_id, "card_id": card_id, "truth": truth, "label": f"{card_id} · {label}", "session_id": session_id,
                                              "pairs": np.vstack([baseline[["p", "a"]].to_numpy(), window[["p", "a"]].to_numpy()])}


@app.route("/replay_list")
def replay_list():
    load_replay_sessions()
    return jsonify({"ok": True, "items": [{k: v for k, v in item.items() if k != "pairs"} for item in replay_sessions.values()]})


@app.route("/replay", methods=["POST"])
def replay():
    load_replay_sessions()
    item = replay_sessions.get(str((request.get_json(silent=True) or {}).get("id", "")))
    if item is None:
        return jsonify({"ok": False, "error": "That recorded session was not found."}), 404
    pairs = [(float(p), float(a)) for p, a in item["pairs"]]
    final_verdict, official, comparison, ensemble_result, extra_assessment, changepoint_z, baseline_jump, baseline_pairs, window_pairs = judge_pairs(item["card_id"], pairs, False, gapline.BASELINE_PAIRS)
    return jsonify({
        "ok": True, "detector": "Hybrid detector", "fast_mode": False, "verdict": final_verdict, "v2": official, "v1_comparison_only": comparison,
        "ensemble": ensemble_result, "cold_start_check": extra_assessment, "terminal_action": UNKNOWN_CARD_ACTION if final_verdict == "NO_RELAY_SIGNS" else None,
        "card_id": item["card_id"], "changepoint_z": round(changepoint_z, 2), "baseline_jump": bool(baseline_jump),
        "pairs_used": {"baseline": len(baseline_pairs), "window": len(window_pairs)},
        "pairs": [{"ppse_ms": round(p, 3), "aid_ms": round(a, 3)} for p, a in pairs],
        "firmware": "", "library": "", "relay_routed": item["truth"] == "relay", "relay_mode": None, "injected_delay_ms": None,
        "replay": {"label": item["label"], "session_id": item["session_id"], "truth": item["truth"]},
    })   # a replay is never written to the demo log


def log_demo_tap(result):
    # live demo log only (data/demo_runs), never the research data
    log_dir = os.path.join(project_root, "data", "demo_runs")
    os.makedirs(log_dir, exist_ok=True)
    path = os.path.join(log_dir, f"server_demo_{datetime.now().strftime('%Y%m%d')}.csv")
    row = {"time": datetime.now().isoformat(timespec="seconds"), "card_id": result["card_id"],
           "detector": result["detector"], "verdict": result["verdict"], "v1_comparison": result["v1_comparison_only"]["decision"],
           "z_same": result["v2"]["z_same"], "z_gap": result["v2"]["z_gap"], "gap_reason": result["v2"]["gap_reason"],
           "window_ppse_ms": result["v2"]["window_ppse_ms"], "window_gap_ms": result["v2"]["window_gap_ms"],
           "ensemble_fired": ",".join(name for name, fired in result["ensemble"]["fired"].items() if fired),
           "changepoint_z": result["changepoint_z"], "baseline_jump": result["baseline_jump"], "relay_routed": result["relay_routed"],
           "relay_mode": result["relay_mode"], "injected_delay_ms": result["injected_delay_ms"],
           "firmware": result["firmware"], "library": result["library"],
           "cold_start_outcome": result["cold_start_check"].get("outcome"),
           "ppse_jitter_ms": result["cold_start_check"].get("checks", {}).get("ppse_jitter", {}).get("value_ms")}
    # a log started by the older server has fewer columns: never mix two layouts in one file
    if os.path.exists(path) and "baseline_jump" not in open(path).readline():
        path = path.replace(".csv", "_with_assessment.csv")   # first new file name for the new layout
    if os.path.exists(path) and "baseline_jump" not in open(path).readline():
        path = path.replace("_with_assessment.csv", "_with_gate.csv")   # the assessment file is also an old layout
    pd.DataFrame([row]).to_csv(path, mode="a", header=not os.path.exists(path), index=False)


if __name__ == "__main__":
    print("Proxima Pay demo server. Detector: hybrid detector (per-card regression-residual check + OR-ensemble; z-score shown, not voting).")
    print("frozen_params.json and the model files are hash checked. The earlier variant is shown beside it for comparison only.")
    app.run(host="127.0.0.1", port=5000, debug=False, threaded=True)
