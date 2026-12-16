# Session collector: sends SELECT PPSE / SELECT AID through the ESP32 reader firmware, adds an injected "relay" delay,
# and records TWO timestamps per command:
#   rtt_card_us  = time the ESP32 measured around the card exchange (card + PN532 only)
#   rtt_total_us = time THIS script measured for the whole path (hop + USB + ESP32 + card)
# Each session (one card placement) has two parts, both with the delays mixed in random order, pair by pair:
#   "fresh"  pairs: the card is restarted (radio field off and on) before every pair, like a new tap;
#                   the first exchange after the restart is what a real reader sees first in a transaction
#   "steady" pairs: the card stays active and the pairs follow each other (low-noise bulk data)
# Failed commands are KEPT in the data (ok=0). A session that cannot go on is saved as "partial".
# Optional real hop (test-only data): --real-hop <IP of the second device> replaces the software wait of the pairs with delay -1 by ONE real network
# round trip of dummy bytes (as long as the command and the answer) to echo_server.py on your own network. No card data goes through the network.
# With --real-hop the session ends with two BLOCKS of pairs that follow each other (like a relayed tap):
#   block_clean:    30 genuine pairs (a clean baseline), then 30 pairs with the real hop (the relay starts after the baseline)
#   block_poisoned: 60 pairs with the real hop (the relay runs from the first pair, so the baseline is already relayed)
# Close the Arduino Serial Monitor first. Run from anywhere:  python collection/collect_session.py

import os
import sys
import random
import socket
import time
from datetime import datetime
import numpy as np
import serial
import pandas as pd
import matplotlib
matplotlib.use("Agg")                          # draw to a file only (no window that could block the script)
import matplotlib.pyplot as plt

# ---- settings ----
PORT = "COM4"
BAUD = 921600                                  # must match Serial.begin in 04_reader_firmware.ino
DEFAULT_DELAYS_MS = "0,1,2,5,10,20,50,100"
WARMUP_PAIRS = 3                               # first steady pairs are marked warmup=1 (ignored in the statistics)
PLANNED_DISTANCES_MM = (5, 11, 23)
# Optional: python collection/collect_session.py --test-set unseen_cards
# saves the session to data/test_only/unseen_cards/ instead of data/dataset/ (test-only data: never trained on, never counted by the audit)
TEST_SET = sys.argv[sys.argv.index("--test-set") + 1] if "--test-set" in sys.argv else None
if TEST_SET:
    print(f"*** TEST-ONLY SESSION: the file will be saved in data/test_only/{TEST_SET}/ and must never be used for training. ***")
# Optional: python collection/collect_session.py --test-set real_hop_home_wifi --real-hop 192.168.1.20   (the IP that echo_server.py printed)
REAL_HOP_ADDRESS = sys.argv[sys.argv.index("--real-hop") + 1] if "--real-hop" in sys.argv else None
REAL_HOP_PORT = 5001
if REAL_HOP_ADDRESS:
    if not TEST_SET:
        raise SystemExit("--real-hop needs --test-set (for example --test-set real_hop_home_wifi): real-hop sessions are test-only data.")
    print(f"*** REAL HOP: pairs with delay -1 go through the network to {REAL_HOP_ADDRESS}:{REAL_HOP_PORT} (dummy bytes only, no card data). ***")
# ------------------

# 1) Ask for the session settings
card_id = input("Card id, for example card_2: ").strip().lower()
if not (card_id.startswith("card_") and card_id[5:].isdigit()):
    raise SystemExit("The card id must look like card_1, card_2, ... (never a card number).")
distance_mm = int(input("Distance in mm (spacer height: 5, 11 or 23): "))
if distance_mm not in PLANNED_DISTANCES_MM:
    print(f"WARNING: {distance_mm} mm is not one of the planned distances {PLANNED_DISTANCES_MM}.")
build = input("Build: build_1 (days 1 to 3) or build_2 (day 4, only after the planned rebuild) [build_1]: ").strip().lower().replace(" ", "_") or "build_1"
if build not in ("build_1", "build_2"):
    raise SystemExit("The build must be build_1 or build_2.")
if build == "build_2":                                                  # build_2 is only for the day-4 rebuild (decision D21 in docs/archive/01_plan_and_decisions.md)
    if input("build_2 means the jig was taken apart and rebuilt (day 4). Is that true? (y/n): ").strip().lower() != "y":
        raise SystemExit("Stopped. Run again and press Enter at the build prompt to use build_1.")
placement = input("Card placement: corner (card pushed into the corner of the stops) or center (card on the marked outline) [corner]: ").strip().lower() or "corner"
if placement not in ("corner", "center"):                               # the two placements of D22 (docs/archive/01_plan_and_decisions.md); nothing else is allowed
    raise SystemExit("Placement must be corner or center. Run again.")
default_delays_text = "-1" if REAL_HOP_ADDRESS else DEFAULT_DELAYS_MS           # -1 = a real network hop (only with --real-hop)
default_pairs_per_delay = "100" if REAL_HOP_ADDRESS else "25"
default_fresh_pairs = "40" if REAL_HOP_ADDRESS else "60"
delays_text = input(f"Delays in ms, comma separated [{default_delays_text}]: ").strip() or default_delays_text
delays_ms = [float(one_delay_text) for one_delay_text in delays_text.split(",")]                  # text -> numbers
if any(one_delay_ms < 0 for one_delay_ms in delays_ms) and not REAL_HOP_ADDRESS:
    raise SystemExit("A delay of -1 means a real network hop and needs --real-hop <IP>.")
pairs_per_delay = int(input(f"Steady pairs (PPSE+AID) per delay [{default_pairs_per_delay}]: ").strip() or default_pairs_per_delay)
extra_genuine_pairs = int(input("Extra steady genuine pairs with no added delay [100]: ").strip() or "100")
fresh_pairs = int(input(f"Fresh-activation pairs, card restarted before each [{default_fresh_pairs}]: ").strip() or default_fresh_pairs)
seed = int(time.time())                                                 # saved in the CSV so the order can be reproduced
print(f"Session: {card_id}, {distance_mm} mm, build {build}, placement {placement}, delays {delays_ms}, {pairs_per_delay} steady pairs each, "
      f"{extra_genuine_pairs} extra genuine, {fresh_pairs} fresh pairs, seed {seed}")

# 2) The commands (hex strings, no spaces)
SELECT_PPSE_HEX = "00A404000E325041592E5359532E444446303100"   # SELECT 2PAY.SYS.DDF01 with Le=00


def hop_wait(delay_ms):
    """Busy-wait for delay_ms (precise to microseconds; time.sleep is too coarse). Returns the measured wait in us."""
    start_ns = time.perf_counter_ns()
    end_ns = start_ns + int(delay_ms * 1_000_000)
    while time.perf_counter_ns() < end_ns:
        pass
    return (time.perf_counter_ns() - start_ns) // 1000


request_counter = 0
expected_reply_len = {"PPSE": 60, "AID": 80}             # answer sizes for the dummy reply (PPSE is updated from the first real answer)
hop_connection = None


def real_hop_round_trip(request_len, reply_len):
    """One network round trip of dummy bytes to echo_server.py. Returns the time in us, or None if the network failed."""
    packet = request_len.to_bytes(2, "big") + reply_len.to_bytes(2, "big") + bytes(request_len)
    try:
        start_ns = time.perf_counter_ns()
        hop_connection.sendall(packet)
        received = 0
        while received < reply_len:
            chunk = hop_connection.recv(reply_len - received)
            if not chunk:
                return None
            received += len(chunk)
        return (time.perf_counter_ns() - start_ns) // 1000
    except OSError:
        return None


if REAL_HOP_ADDRESS:
    try:
        hop_connection = socket.create_connection((REAL_HOP_ADDRESS, REAL_HOP_PORT), timeout=5)
    except OSError as error:
        raise SystemExit(f"Cannot reach the echo server at {REAL_HOP_ADDRESS}:{REAL_HOP_PORT} ({error}). Start echo_server.py on the second device first.")
    hop_connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    for _ in range(10):                                  # the first packets of a connection are slow: warm it up, nothing is recorded
        real_hop_round_trip(20, 60)
    print(f"Real hop connected to {REAL_HOP_ADDRESS}:{REAL_HOP_PORT}.")


def exchange(ser, apdu_hex, want_data, delay_ms):
    """Send one APDU through the reader firmware with the injected hop. Returns a dict with both timestamps."""
    global request_counter
    request_counter += 1
    request = f"C,{request_counter},{1 if want_data else 0},{apdu_hex}\n".encode()

    t0_ns = time.perf_counter_ns()                       # start of the whole path
    if delay_ms < 0:                                     # real hop: one network round trip before the command, no software wait
        command_name = "PPSE" if apdu_hex == SELECT_PPSE_HEX else "AID"
        hop_us = real_hop_round_trip(len(apdu_hex) // 2, expected_reply_len[command_name])
        if hop_us is None:
            return {"ok": 0, "error": "network hop failed", "rtt_total_us": (time.perf_counter_ns() - t0_ns) // 1000, "hop_us": float("nan")}
        half_delay_ms = 0
    else:
        half_delay_ms = delay_ms / 2
        hop_us = hop_wait(half_delay_ms)                 # half of the hop delay before the command...
    ser.write(request)
    line = ser.readline().decode(errors="ignore").strip()
    hop_us += hop_wait(half_delay_ms)                    # ...and half after the answer
    t1_ns = time.perf_counter_ns()                       # end of the whole path

    parts = line.split(",")
    if len(parts) < 6 or parts[0] != "R":
        return {"ok": 0, "error": line, "rtt_total_us": (t1_ns - t0_ns) // 1000, "hop_us": hop_us}
    return {
        "ok": int(parts[2]),
        "rtt_card_us": int(parts[3]),                    # measured by the ESP32
        "resp_len": int(parts[4]),
        "sw": parts[5],
        "data_hex": parts[6] if len(parts) > 6 else "",
        "rtt_total_us": (t1_ns - t0_ns) // 1000,         # measured by this script
        "hop_us": hop_us,                                # how long the injected waits really took
        "error": "",
    }


def restart_card(ser):
    """Ask the reader firmware to restart the card (radio field off and on) and activate it again. True if the card was found."""
    for attempt in range(3):
        ser.write(b"REACT\n")
        answer = ser.readline().decode(errors="ignore").strip()
        if "REACT,1" in answer:
            return True
    return False


def make_row(pair_index, mode, command, delay_ms, result, good, warmup, after_recovery):
    """One CSV row. Used for both parts of the session, so the columns are always the same."""
    return {
        "session_id": session_id, "card_id": card_id, "distance_mm": distance_mm, "build": build, "placement": placement,
        "lib_version": lib_version, "seed": seed, "mode": mode,
        "pair_index": pair_index, "warmup": warmup, "command": command, "delay_ms": delay_ms,
        "label": "genuine" if delay_ms == 0 else "delayed",       # genuine = no added delay
        "rtt_card_us": result.get("rtt_card_us", float("nan")), "rtt_total_us": result["rtt_total_us"],
        "hop_us": result.get("hop_us", float("nan")), "resp_len": result.get("resp_len", 0), "sw": result.get("sw", ""),
        "ok": 1 if good else 0, "after_recovery": after_recovery,
    }


# 3) Open the port, reset the board, wait for READY
ser = serial.Serial(PORT, BAUD, timeout=3)
ser.setDTR(False)
ser.setRTS(True)
time.sleep(0.1)
ser.setRTS(False)
lib_version = None
start_wait = time.time()
while lib_version is None:
    line = ser.readline().decode(errors="ignore").strip()
    # The ESP32 boot messages arrive as garbage (115200 baud read at 921600) and can be glued to the front
    # of the READY line, so look for the keyword anywhere in the line instead of at the start.
    if "READY," in line:
        lib_version = line.split("READY,")[1].strip()
    elif "ERROR," in line:
        raise SystemExit("Board error: " + line.split("ERROR,")[1])
    elif time.time() - start_wait > 10:
        print("No READY yet. Press the EN button on the ESP32 now...")
        start_wait = time.time() + 30
print("Board ready, library =", lib_version)
if lib_version != "patched2":
    print("WARNING: all data must use the patched2 library. Do not keep this session unless you know why.")

# 4) Activate the card (retry until it is on the antenna)
input("Put the spacer under the antenna, REMOVE the card, then press Enter, then place the card flat and keep it still...")
ser.reset_input_buffer()
activated = False
for attempt in range(40):
    ser.write(b"ACT\n")
    answer = ser.readline().decode(errors="ignore").strip()
    if answer == "ACT,1":
        activated = True
        break
if not activated:
    ser.close()
    raise SystemExit("No card found. Place the card flat on the antenna and run again.")
print("Card activated.")

# 5) SELECT PPSE once, read the AID from the answer (tag 4F), build SELECT AID (this first exchange is not recorded)
first_ppse_result = exchange(ser, SELECT_PPSE_HEX, True, 0)
if not first_ppse_result["ok"] or first_ppse_result.get("sw") != "9000":
    ser.close()
    raise SystemExit(f"First SELECT PPSE failed: {first_ppse_result}")
ppse_answer_bytes = bytes.fromhex(first_ppse_result["data_hex"])
expected_reply_len["PPSE"] = first_ppse_result.get("resp_len", 60) or 60
aid = None
for byte_position in range(len(ppse_answer_bytes) - 1):
    length = ppse_answer_bytes[byte_position + 1]
    if ppse_answer_bytes[byte_position] == 0x4F and 0 < length <= 16 and byte_position + 2 + length <= len(ppse_answer_bytes):
        aid = ppse_answer_bytes[byte_position + 2:byte_position + 2 + length]
        break
if aid is None:
    ser.close()
    raise SystemExit("No AID (tag 4F) found in the PPSE answer.")
select_aid_hex = "00A40400" + f"{len(aid):02X}" + aid.hex().upper()    # no Le byte, as in the earlier steps
if "--aid-le" in sys.argv:                                               # optional: a card that answers 6700 to SELECT AID without Le (card_6)
    select_aid_hex += "00"
    print("NOTE: --aid-le is on: SELECT AID is sent WITH a final Le byte (00). Write this down for the session (one byte longer than for cards 1 to 5).")
commands = (("PPSE", SELECT_PPSE_HEX), ("AID", select_aid_hex))

# 6) Build the schedules. Every delay appears pairs_per_delay times, plus extra genuine pairs, in random order.
base_schedule = [one_delay_ms for one_delay_ms in delays_ms for _ in range(pairs_per_delay)] + [0.0] * extra_genuine_pairs
rng = random.Random(seed)
steady_schedule = base_schedule[:]
rng.shuffle(steady_schedule)
steady_schedule = [0.0] * WARMUP_PAIRS + steady_schedule               # warm-up pairs first, no hop
fresh_schedule = [rng.choice(base_schedule) for _ in range(fresh_pairs)]   # same delay mix as the steady part
print(f"AID found ({len(aid)} bytes). Running {len(fresh_schedule)} fresh pairs and {len(steady_schedule)} steady pairs...")

# 7) Run the session. A failed command is KEPT (ok=0); the session carries on unless the card is really lost.
rows = []
session_id = datetime.now().strftime("%Y%m%d_%H%M%S")
run_status = "complete"
pair_index = 0

# 7a) Fresh part: restart the card before every pair
failed_in_a_row = 0
for delay_ms in fresh_schedule:
    if not restart_card(ser):
        run_status = "partial: card lost during the fresh pairs"
        break
    pair_failed = False
    for command, apdu_hex in commands:
        result = exchange(ser, apdu_hex, False, delay_ms)
        good = bool(result["ok"]) and result.get("sw") == "9000"
        pair_failed = pair_failed or not good
        rows.append(make_row(pair_index, "fresh", command, delay_ms, result, good, warmup=0, after_recovery=0))
    pair_index += 1
    failed_in_a_row = failed_in_a_row + 1 if pair_failed else 0
    if failed_in_a_row >= 3:
        run_status = "partial: 3 failed fresh pairs in a row"
        break
    if pair_index % 20 == 0:
        print(f"   fresh pair {pair_index} of {len(fresh_schedule)}  last total {result['rtt_total_us'] / 1000:.2f} ms")

# 7b) Steady part: the card stays active; after a failed pair the card is restarted
if run_status == "complete":
    failed_in_a_row = 0
    after_recovery = 0
    for steady_index, delay_ms in enumerate(steady_schedule):
        pair_failed = False
        for command, apdu_hex in commands:
            result = exchange(ser, apdu_hex, False, delay_ms)
            good = bool(result["ok"]) and result.get("sw") == "9000"
            pair_failed = pair_failed or not good
            rows.append(make_row(pair_index, "steady", command, delay_ms, result, good,
                                 warmup=1 if steady_index < WARMUP_PAIRS else 0, after_recovery=after_recovery))
            after_recovery = 0
        pair_index += 1
        if pair_failed:
            failed_in_a_row += 1
            print(f"   steady pair {steady_index}: a command failed (kept in the data); restarting the card...")
            if failed_in_a_row >= 3:
                run_status = "partial: 3 failed steady pairs in a row"
                break
            if not restart_card(ser):
                run_status = "partial: card lost and not found again"
                break
            after_recovery = 1
        else:
            failed_in_a_row = 0
        if (steady_index + 1) % 50 == 0:
            print(f"   steady pair {steady_index + 1} of {len(steady_schedule)}  last total {result['rtt_total_us'] / 1000:.2f} ms")

# 7c) Blocks (real hop only): pairs that follow each other, like a relayed tap. The card is restarted before each block.
if REAL_HOP_ADDRESS and run_status == "complete":
    block_plans = [("block_clean", [0.0] * 30 + [-1.0] * 30), ("block_poisoned", [-1.0] * 60)]
    for block_mode, block_schedule in block_plans:
        if not restart_card(ser):
            run_status = "partial: card lost before the blocks"
            break
        print(f"   block {block_mode}: {len(block_schedule)} pairs in a row...")
        failed_in_a_row = 0
        after_recovery = 0
        for delay_ms in block_schedule:
            pair_failed = False
            for command, apdu_hex in commands:
                result = exchange(ser, apdu_hex, False, delay_ms)
                good = bool(result["ok"]) and result.get("sw") == "9000"
                pair_failed = pair_failed or not good
                rows.append(make_row(pair_index, block_mode, command, delay_ms, result, good, warmup=0, after_recovery=after_recovery))
                after_recovery = 0
            pair_index += 1
            if pair_failed:
                failed_in_a_row += 1
                if failed_in_a_row >= 3:
                    run_status = "partial: 3 failed block pairs in a row"
                    break
                if not restart_card(ser):
                    run_status = "partial: card lost during the blocks"
                    break
                after_recovery = 1
            else:
                failed_in_a_row = 0
        if run_status != "complete":
            break
ser.close()

# 8) Save and print a short summary
session_table = pd.DataFrame(rows)
session_table["run_status"] = run_status
if REAL_HOP_ADDRESS:
    session_table["hop_target"] = REAL_HOP_ADDRESS                  # which echo server (second device) the real hop went to
session_table["overhead_us"] = session_table["rtt_total_us"] - session_table["rtt_card_us"] - session_table["hop_us"]    # USB + Python + serial, outside the card
project_data = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
data_dir = os.path.join(project_data, "test_only", TEST_SET) if TEST_SET else os.path.join(project_data, "dataset")   # <project>/data/dataset, or data/test_only/<name> with --test-set
os.makedirs(data_dir, exist_ok=True)
suffix = "" if run_status == "complete" else "_partial"
path = os.path.join(data_dir, f"session_{lib_version}_{card_id}_{distance_mm}mm_{build}_{placement}_{session_id}{suffix}.csv")
session_table.to_csv(path, index=False)
print("\nSaved", path, "with", len(session_table), "rows")
failed_rows = int((session_table["ok"] == 0).sum())
print(f"Session status: {run_status}. Failed commands: {failed_rows} of {len(session_table)} ({100.0 * failed_rows / len(session_table):.1f} %). "
      "They are kept in the file (ok=0) and excluded from the statistics below.")

good_rows = session_table[(session_table["warmup"] == 0) & (session_table["ok"] == 1) & (session_table["after_recovery"] == 0)]
for mode in ("fresh", "steady"):
    mode_rows = good_rows[(good_rows["mode"] == mode) & (good_rows["command"] == "PPSE")]
    if len(mode_rows) == 0:
        continue
    print(f"\n--- {mode} pairs, SELECT PPSE, means per injected delay (ms) ---")
    summary = mode_rows.groupby("delay_ms").agg(
        n=("rtt_total_us", "size"),
        rtt_total_ms=("rtt_total_us", lambda column_us: column_us.mean() / 1000),
        rtt_card_ms=("rtt_card_us", lambda column_us: column_us.mean() / 1000),
        hop_ms=("hop_us", lambda column_us: column_us.mean() / 1000),
        overhead_ms=("overhead_us", lambda column_us: column_us.mean() / 1000),
    )
    print(summary.round(3).to_string())

if REAL_HOP_ADDRESS:
    for block_mode in ("block_clean", "block_poisoned"):
        block_rows = good_rows[(good_rows["mode"] == block_mode) & (good_rows["command"] == "PPSE")]
        if len(block_rows) > 0:
            print(f"\n--- {block_mode} (SELECT PPSE): " + ", ".join(
                f"{'real hop' if delay < 0 else 'genuine'} n {len(group)} median {group['rtt_total_us'].median() / 1000:.2f} ms" for delay, group in block_rows.groupby("delay_ms")) + " ---")
    hop_ms_values = good_rows[(good_rows["mode"] == "steady") & (good_rows["delay_ms"] < 0)]["hop_us"] / 1000.0
    if len(hop_ms_values) > 0:
        print(f"\n--- real hop (steady pairs, per command): n {len(hop_ms_values)}, median {hop_ms_values.median():.2f} ms, "
              f"5% {hop_ms_values.quantile(0.05):.2f}, 95% {hop_ms_values.quantile(0.95):.2f}, max {hop_ms_values.max():.2f} ms ---")

# 8a) Check 1: does the injected delay show up with the right size? (steady PPSE rows: slope of total time against delay)
steady_ppse = good_rows[(good_rows["mode"] == "steady") & (good_rows["command"] == "PPSE")]
per_delay = steady_ppse.groupby("delay_ms")["rtt_total_us"].mean() / 1000.0
delay_check_ok = False
if len(per_delay) >= 3:
    slope = float(np.polyfit(per_delay.index.values, per_delay.values, 1)[0])
    delay_check_ok = 0.95 <= slope <= 1.05
    print(f"\n--- delay check: total time rises {slope:.3f} ms per 1 ms of injected delay (should be about 1.000) -> "
          f"{'OK' if delay_check_ok else 'WARNING'}")
else:
    print("\n--- delay check: needs at least 3 different delays in the session (skipped) ---")

# 8b) Check 2: the path outside the card should be steady (about 3.5 to 4 ms, std about 0.2 ms on card_1)
print("\n--- overhead check (path outside the card, steady pairs) ---")
overhead_ok = True
for command in ["PPSE", "AID"]:
    overhead_ms_values = good_rows[(good_rows["mode"] == "steady") & (good_rows["command"] == command)]["overhead_us"] / 1000.0
    if len(overhead_ms_values) < 5:
        continue
    median_ms = overhead_ms_values.median()
    std_ms = overhead_ms_values.std()
    spikes = int((overhead_ms_values > median_ms + 1.5).sum())             # hiccups: more than 1.5 ms above normal
    spike_percent = 100.0 * spikes / len(overhead_ms_values)
    problems_found = []
    if not (2.0 <= median_ms <= 6.0):
        problems_found.append(f"median {median_ms:.2f} ms is outside the usual 2 to 6 ms")
    if std_ms > 0.5:
        problems_found.append(f"spread {std_ms:.2f} ms is larger than 0.5 ms")
    if spike_percent > 3.0 and len(overhead_ms_values) >= 50:              # the hiccup rule needs enough samples to mean anything
        problems_found.append(f"{spike_percent:.1f} % of exchanges had a hiccup above +1.5 ms")
    status = "OK" if not problems_found else "WARNING: " + "; ".join(problems_found)
    print(f"   {command}: median {median_ms:.2f} ms, std {std_ms:.2f} ms, hiccups {spikes} ({spike_percent:.1f} %)  -> {status}")
    overhead_ok = overhead_ok and not problems_found
if not overhead_ok:
    print("   The laptop path was noisy. Plug in the charger, set Windows to 'Best performance', close other programs.")

# 8c) One-line verdict for the session
verdict_ok = run_status == "complete" and (delay_check_ok or REAL_HOP_ADDRESS) and overhead_ok and failed_rows == 0
print("\n=== SESSION VERDICT:", "GOOD" if verdict_ok else "CHECK THE LINES ABOVE (the file is kept either way)", "===")

# 9) One plot per session (steady pairs), saved next to the CSV
if len(steady_ppse) > 0:
    data_rows = good_rows[good_rows["mode"] == "steady"]
    fig, axes = plt.subplots(1, 3, figsize=(16, 4.5))
    for command in ["PPSE", "AID"]:
        command_rows = data_rows[data_rows["command"] == command]
        axes[0].plot(command_rows["pair_index"], command_rows["rtt_total_us"] / 1000, ".", label=command)
        axes[1].hist(command_rows["overhead_us"] / 1000, bins=30, alpha=0.6, label=command)
    axes[0].set_xlabel("pair (time order)"); axes[0].set_ylabel("rtt_total_ms"); axes[0].set_title("Total time over the session"); axes[0].legend()
    axes[1].set_xlabel("overhead_ms (outside the card)"); axes[1].set_ylabel("count"); axes[1].set_title("Overhead noise"); axes[1].legend()
    time_outside_card = data_rows.assign(extra_ms=(data_rows["rtt_total_us"] - data_rows["rtt_card_us"]) / 1000)
    by_delay = time_outside_card.groupby("delay_ms")["extra_ms"].agg(["mean", "std"]).reset_index()
    axes[2].errorbar(by_delay["delay_ms"], by_delay["mean"], yerr=by_delay["std"].fillna(0), fmt="o", label="measured (mean +/- std)")
    baseline_ms = by_delay.loc[by_delay["delay_ms"] == by_delay["delay_ms"].min(), "mean"].iloc[0]
    axes[2].plot(by_delay["delay_ms"], by_delay["delay_ms"] + baseline_ms, "--", label="ideal: delay + overhead")
    axes[2].set_xlabel("injected delay_ms"); axes[2].set_ylabel("rtt_total - rtt_card (ms)"); axes[2].set_title("Does the delay show up?"); axes[2].legend()
    fig.suptitle(f"{card_id}, {distance_mm} mm, {build}, {placement}, {lib_version}, session {session_id}")
    plt.tight_layout()
    plt.savefig(path.replace(".csv", ".png"))
    print("Saved", path.replace(".csv", ".png"))
