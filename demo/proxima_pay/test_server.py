# Tests for server.py with Flask's test client and a fake serial port - no real ESP32, PN532 or OLED needed.
# They check the SERVER'S OWN logic: the serial protocol (request ids, late replies, firmware 04 / 06 detection,
# OLED screens and when they are sent), the tap procedure, the relay switch, the card choice, error handling, and
# that the verdict is exactly what detector/card_regression_detector.py (Per-card regression-residual detector) says for those pairs.
# They do NOT and cannot prove the real hardware, the real OLED or real card timing behave this way:
# see HARDWARE_TEST.md for the real test, which only the owner can run.
#
# Timing can not come from a fake serial port (it answers instantly), so the timing tests replace server.exchange
# with a scripted one that returns chosen times. The real exchange() is tested on its own (protocol only).
#
# Run:   python demo/proxima_pay/test_server.py

import importlib.util
import hashlib
import os
import re
import sys
import binascii
import numpy as np
import flask

here = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.join(here, "..", "..")
SELECT_PPSE_HEX = "00A404000E325041592E5359532E444446303100"   # must match server.py's own constant exactly
OLED_WORDS_NEW = {"GENUINE", "RELAY", "UNCERTAIN", "READY", "MEASURING", "RETRY"}   # firmware 06 of 2026-10-29
OLED_WORDS_OLD = {"GENUINE", "RELAY", "UNCERTAIN", "READY"}                         # firmware 06 before that


def load_server():
    spec = importlib.util.spec_from_file_location("server", os.path.join(here, "server.py"))
    module = importlib.util.module_from_spec(spec)
    original_run = flask.Flask.run
    flask.Flask.run = lambda self, **kwargs: None   # never actually bind a port while importing
    spec.loader.exec_module(module)
    flask.Flask.run = original_run
    module.real_log_demo_tap = module.log_demo_tap  # kept so one test can run it into a temporary folder
    module.log_demo_tap = lambda result: None       # tests must not write into data/demo_runs
    module.REPLY_DEADLINE_S = {"C": 0.3, "ACT": 0.3, "REACT": 0.3, "V": 0.3}   # short waits, so a missing reply fails fast
    return module


def ppse_response_hex(aid_hex):
    aid_bytes = bytes.fromhex(aid_hex)
    data = bytes([0x4F, len(aid_bytes)]) + aid_bytes
    return binascii.hexlify(data).decode().upper()


class FakeSerial:
    """Answers like the real firmware: every command puts its reply line in a queue; readline() takes the next one
    or returns b"" (a timeout). firmware = "06_new", "06_old" or "04" decides how V,<word> is answered."""

    def __init__(self, firmware="06_new", aid_hex="A0000000031010", needs_aid_le=False, react_works=True,
                 boot_lines=(), swallow_card_replies=0):
        self.firmware = firmware
        self.aid_hex = aid_hex
        self.needs_aid_le = needs_aid_le
        self.react_works = react_works
        self.queue = [line.encode() + b"\n" for line in boot_lines]
        self.swallow_card_replies = swallow_card_replies   # this many C replies are held back and sent late
        self.held_back = []
        self.aid_attempts = 0
        self.commands = []   # every command line written, in order
        self.closed = False

    def close(self):
        self.closed = True

    def reset_input_buffer(self):
        self.queue = []

    def setDTR(self, value):
        pass

    def setRTS(self, value):
        pass

    def readline(self):
        return self.queue.pop(0) if self.queue else b""

    def reply(self, text):
        self.queue.append(text.encode() + b"\n")

    def write(self, data):
        line = data.decode().strip()
        self.commands.append(line)
        if line == "ACT":
            self.reply("ACT,1")
        elif line == "REACT":
            self.reply("REACT,1" if self.react_works else "REACT,0")
        elif line.startswith("V,"):
            word = line[2:]
            if self.firmware == "04":
                self.reply("ERROR,unknown request")
            else:
                allowed = OLED_WORDS_NEW if self.firmware == "06_new" else OLED_WORDS_OLD
                self.reply("V,OK" if word in allowed else "V,ERROR")
        elif line.startswith("C,"):
            request_id = line.split(",")[1]
            if SELECT_PPSE_HEX in line:
                answer = f"R,{request_id},1,500,20,9000,{ppse_response_hex(self.aid_hex)}"
            elif self.needs_aid_le:
                self.aid_attempts += 1
                answer = f"R,{request_id},1,500,20,{'6700' if self.aid_attempts == 1 else '9000'}"
            else:
                answer = f"R,{request_id},1,500,20,9000"
            if self.swallow_card_replies > 0:
                self.swallow_card_replies -= 1
                self.held_back.append(answer)   # this reply comes too late: only after the NEXT command
            else:
                for late in self.held_back:
                    self.reply(late)
                self.held_back = []
                self.reply(answer)
        else:
            self.reply("ERROR,unknown request")


class ScriptedExchange:
    """Stands in for server.exchange: gives back the planned (ppse_ms, aid_ms) of each pair in order, can make chosen
    pairs fail or raise, and records whether each call went through the relay."""

    def __init__(self, planned_pairs, failing_pairs=(), raise_at_call=None, error=None):
        self.planned_pairs = list(planned_pairs)
        self.failing_pairs = set(failing_pairs)
        self.raise_at_call = raise_at_call
        self.error = error
        self.call_count = 0
        self.relay_flags = []

    def __call__(self, apdu_hex, through_relay):
        if self.raise_at_call is not None and self.call_count == self.raise_at_call:
            raise self.error
        pair_number = self.call_count // 2
        is_ppse = self.call_count % 2 == 0
        self.call_count += 1
        self.relay_flags.append(through_relay)
        if pair_number in self.failing_pairs or pair_number >= len(self.planned_pairs):
            return False, 1.0
        ppse_ms, aid_ms = self.planned_pairs[pair_number]
        return True, (ppse_ms if is_ppse else aid_ms)


def pairs_on_line(server, card_id, gap_ms, how_many, shift_ms=0.0, seed=0):
    card = server.frozen_params["cards"][card_id]
    random_numbers = np.random.default_rng(seed)
    ppse_ms = card["slope"] * gap_ms + card["icept"] + shift_ms + random_numbers.normal(0, 0.05, how_many)
    aid_ms = ppse_ms + gap_ms + random_numbers.normal(0, 0.05, how_many)
    return list(zip(ppse_ms.tolist(), aid_ms.tolist()))


def middle_gap(server, card_id):
    card = server.frozen_params["cards"][card_id]
    return (card["gap_lo"] + card["gap_hi"]) / 2


def connected_state(server, ser=None, firmware="06_oled", oled_extra_screens=True, **overrides):
    server.state.update({"ser": ser or FakeSerial(), "hardware_connected": True, "select_aid_hex": None,
                         "last_aid_hex": None, "card_id": None, "aid_le": False, "relay_on": False,
                         "relay_mode": "real_hop", "hop_connection": None, "library": "patched2",
                         "firmware": firmware, "oled_extra_screens": oled_extra_screens, "stale_lines_skipped": 0})
    server.state.update(overrides)
    return server.state


def check(label, condition):
    print(("PASS " if condition else "FAIL ") + label)
    return bool(condition)


def tap_with(server, planned_pairs, card_id, failing_pairs=(), relay_on=False, relay_mode="laptop", ser=None,
             firmware="06_oled", oled_extra_screens=True, scripted=None, fast=False):
    connected_state(server, ser=ser, firmware=firmware, oled_extra_screens=oled_extra_screens,
                    relay_on=relay_on, relay_mode=relay_mode)
    scripted = scripted or ScriptedExchange(planned_pairs, failing_pairs)
    real_exchange = server.exchange
    server.exchange = scripted
    try:
        response = server.app.test_client().post("/tap", json={"card_id": card_id, "fast": fast})
    finally:
        server.exchange = real_exchange
    return response, scripted


def connect_with(server, fake):
    real_serial_class = server.serial.Serial
    server.serial.Serial = lambda *args, **kwargs: fake
    try:
        return server.app.test_client().post("/connect", json={"port": "COM_TEST"})
    finally:
        server.serial.Serial = real_serial_class


# ---------------------------------------------------------------- connecting and finding out which firmware runs
def test_connect_closes_stale_handle(server):
    old = FakeSerial()
    connected_state(server, ser=old)
    real_serial_class = server.serial.Serial
    server.serial.Serial = lambda *args, **kwargs: (_ for _ in ()).throw(OSError("no board in the test"))
    server.app.test_client().post("/connect", json={"port": "COM_TEST"})
    server.serial.Serial = real_serial_class
    return check("/connect closes the old serial handle before opening a new one", old.closed)


def test_connect_detects_each_firmware(server):
    results = []
    for firmware, expected_firmware, expected_extra in [("06_new", "06_oled", True), ("06_old", "06_oled", False), ("04", "04_reader", False)]:
        fake = FakeSerial(firmware=firmware, boot_lines=["ets Jun  8 2016 00:22:57", "READY,patched2"])
        data = connect_with(server, fake).get_json()
        results.append(check(f"/connect with firmware {firmware}: reports {data.get('firmware')}, extra OLED screens {data.get('oled_extra_screens')}",
                             data.get("ok") and data["firmware"] == expected_firmware and data["oled_extra_screens"] == expected_extra))
    fake = FakeSerial(firmware="04", boot_lines=["READY,patched2"])
    connect_with(server, fake)
    results.append(check(f"firmware 04: only the probe V was sent, nothing after it ({fake.commands})", fake.commands == ["V,MEASURING"]))
    fake = FakeSerial(firmware="06_new", boot_lines=["READY,patched2"])
    connect_with(server, fake)
    results.append(check(f"new 06: probe, then the READY screen ({fake.commands})", fake.commands == ["V,MEASURING", "V,READY"]))
    return results


def test_connect_refuses_other_library(server):
    results = []
    for library in ["original", "patched"]:
        response = connect_with(server, FakeSerial(boot_lines=[f"READY,{library}"]))
        data = response.get_json()
        results.append(check(f"/connect refuses READY,{library} (503, says patched2): {data.get('error', '')[:70]}...",
                             response.status_code == 503 and "patched2" in data["error"] and not server.state["hardware_connected"]))
    return results


def test_connect_reports_boot_errors(server):
    response = connect_with(server, FakeSerial(boot_lines=["ERROR,OLED not found (check wiring, I2C address 0x3C)"]))
    data = response.get_json()
    return check(f"a board stuck on 'OLED not found' gives that message: {data.get('error')}",
                 response.status_code == 503 and "OLED not found" in data["error"])


# ---------------------------------------------------------------- the serial protocol itself
def test_real_exchange_uses_its_own_request_id(server):
    fake = FakeSerial()
    connected_state(server, ser=fake)
    first = server.exchange(SELECT_PPSE_HEX, through_relay=False)
    second = server.exchange(SELECT_PPSE_HEX, through_relay=False)
    ids = [line.split(",")[1] for line in fake.commands if line.startswith("C,")]
    return check(f"real exchange(): both ok, request ids differ {ids}", first[0] and second[0] and len(set(ids)) == 2)


def test_late_reply_is_skipped_not_misread(server):
    fake = FakeSerial(swallow_card_replies=1)   # the first reply arrives only after the second command
    connected_state(server, ser=fake)
    first_ok, _ = server.exchange(SELECT_PPSE_HEX, through_relay=False)
    second_ok, _ = server.exchange(SELECT_PPSE_HEX, through_relay=False)
    return check(f"a reply that comes too late: first exchange fails (no wrong answer used), second gets ITS reply, "
                 f"stale lines skipped {server.state['stale_lines_skipped']}",
                 not first_ok and second_ok and server.state["stale_lines_skipped"] == 1)


def test_firmware_06_source_supports_every_server_command(server):
    source = open(os.path.join(project_root, "firmware/06_oled_display/06_oled_display.ino"), encoding="utf-8").read()
    server_source = open(os.path.join(here, "server.py"), encoding="utf-8").read()
    sent_words = set(re.findall(r'show_on_oled\("([A-Z]+)"\)', server_source)) | {"MEASURING"}
    handled = all(token in source for token in ['line == "PING"', 'line == "ACT"', 'line == "REACT"', 'line.startsWith("C,")', 'line.startsWith("V,")'])
    words_ok = all(f'word == "{word}"' in source for word in sent_words | OLED_WORDS_NEW)
    reply_has_id = 'Serial.print("R,");\n    Serial.print(id);' in source
    return check(f"firmware 06 source handles PING, ACT, REACT, C and V, every screen word the server sends {sorted(sent_words)}, "
                 f"and echoes the request id in R replies", handled and words_ok and reply_has_id)


def test_firmware_04_untouched_and_library_patched2(server):
    def sha(path):
        return hashlib.sha256(open(path, "rb").read()).hexdigest()
    firmware_04 = sha(os.path.join(project_root, "firmware/04_reader_firmware/04_reader_firmware.ino"))
    installed = os.path.expanduser(r"~\Documents\Arduino\libraries\PN532_SPI")
    same_library = all(sha(os.path.join(installed, name)) == sha(os.path.join(project_root, "firmware/pn532_library_patch", name + ".patched2"))
                       for name in ["PN532_SPI.cpp", "PN532_SPI.h"]) if os.path.isdir(installed) else False
    return [check(f"firmware 04 is unchanged (sha256 {firmware_04[:8]}, recorded 3a63aa22)", firmware_04.startswith("3a63aa22")),
            check("installed PN532_SPI library = the project's patched2 copy (byte for byte)", same_library)]


# ---------------------------------------------------------------- the tap
def test_tap_refuses_when_not_connected(server):
    server.state["hardware_connected"] = False
    response = server.app.test_client().post("/tap", json={"card_id": "card_1"})
    return check("/tap refuses with 503 when not connected", response.status_code == 503)


def test_tap_refuses_bad_card_id(server):
    results = []
    for bad_value in ["card_9", "", None, "CARD_1"]:
        connected_state(server)
        response = server.app.test_client().post("/tap", json={"card_id": bad_value})
        results.append(check(f"/tap refuses card_id {bad_value!r} with 400 and no verdict",
                             response.status_code == 400 and "verdict" not in response.get_json()))
    return results


def test_dashboard_served_at_root(server):
    response = server.app.test_client().get("/")
    # the page is the built React interface (interface/dist)
    return check("GET / serves the built interface", response.status_code == 200 and "<title>Proxima · Relay Detector</title>".encode() in response.data)


def test_auto_detects_the_extra_byte(server):
    connected_state(server, ser=FakeSerial(needs_aid_le=True))
    server.identify_card()
    return check("identify_card adds the extra Le byte after a real 6700", server.state["select_aid_hex"].endswith("00") and server.state["aid_le"])


def test_genuine_tap_relay_off_and_oled_order(server):
    planned = pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40)
    fake = FakeSerial()
    response, scripted = tap_with(server, planned, "card_2", relay_on=False, ser=fake)
    data = response.get_json()
    expected = server.gapline.decide(server.frozen_params, "card_2", planned[:30], planned[30:], "V2")["decision"]
    screens = [line for line in fake.commands if line.startswith("V,")]
    first_react = fake.commands.index("REACT")
    return [
        check(f"relay OFF, card_2 in range: verdict {data.get('verdict')} (want GENUINE) and equal to card_regression_detector.decide",
              data.get("verdict") == "GENUINE" == expected),
        check("relay OFF: none of the 80 exchanges went through the relay", len(scripted.relay_flags) == 80 and not any(scripted.relay_flags)),
        check("the tap used 30 baseline pairs and 10 window pairs", data.get("pairs_used") == {"baseline": 30, "window": 10}),
        check("the result lists the 40 measured pairs in order (for the page's timing chart)",
              len(data.get("pairs", [])) == 40 and [round(pair["ppse_ms"], 3) for pair in data["pairs"]] == [round(ppse, 3) for ppse, _ in planned]),
        check(f"OLED: MEASURING before the card restart, the verdict after, nothing else ({screens})",
              screens == ["V,MEASURING", "V,GENUINE"] and fake.commands.index("V,MEASURING") < first_react),
    ]


def test_relay_on_goes_through_relay_from_the_first_pair(server):
    planned = pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40, shift_ms=10)
    response, scripted = tap_with(server, planned, "card_2", relay_on=True, relay_mode="laptop")
    data = response.get_json()
    return [
        check("relay ON: all 80 exchanges, baseline included, went through the relay", len(scripted.relay_flags) == 80 and all(scripted.relay_flags)),
        check(f"relay ON (+10 ms from the first pair, gap in range): verdict {data.get('verdict')} (want RELAY, from the gap line)",
              data.get("verdict") == "RELAY" and data["v2"]["gap_state"] == "relay" and not data["v2"]["same_session_fired"]),
        check("relay ON: the result says which relay mode was used", data.get("relay_routed") is True and data.get("relay_mode") == "laptop"),
    ]


def test_laptop_relay_replays_recorded_blocks_in_order(server):
    # each command must get the NEXT recorded delay of one 60-pair block, never a random draw from all sessions
    connected_state(server, relay_on=True, relay_mode="laptop")
    server.state["relay_profile"] = "wifi"
    trace_ms, block = server.pick_relay_trace("card_2")
    recorded_ms = block["hop_ms"]
    start_index = next(index for index in range(0, 2 * server.LAST_START_PAIR + 1, 2) if list(trace_ms[:80]) == recorded_ms[index:index + 80])
    # run 6 real exchange() calls with the reader and the busy-wait replaced, and record the waits
    server.state["relay_trace_ms"], server.state["trace_position"], server.state["capped_commands"] = trace_ms, 0, 0
    waits_ms = []
    real_wait, real_send = server.hop_wait, server.send_card_command
    server.hop_wait = lambda delay_ms: waits_ms.append(delay_ms)
    server.send_card_command = lambda apdu_hex, want_data=False: "R,1,1,0,0,9000"
    try:
        for _ in range(6):
            server.exchange(server.SELECT_PPSE_HEX, True)
    finally:
        server.hop_wait, server.send_card_command = real_wait, real_send
    used_ms = [waits_ms[index] * 2 for index in range(0, len(waits_ms), 2)]   # half before + half after each command
    wanted_ms = [min(value, server.MAX_LAPTOP_RELAY_MS) for value in trace_ms[:6]]
    return [
        check(f"laptop relay: complete recorded blocks loaded (wifi {len(server.relay_blocks['wifi'])}, hotspot {len(server.relay_blocks['hotspot'])}, 120 delays each)",
              len(server.relay_blocks["wifi"]) > 0 and len(server.relay_blocks["hotspot"]) > 0
              and all(len(item["hop_ms"]) == 120 for blocks in server.relay_blocks.values() for item in blocks)),
        check(f"laptop relay: the block comes from another card ({block['card_id']}, reader card_2)", block["card_id"] != "card_2"),
        check(f"laptop relay: the tap starts at pair {start_index // 2} (0-{server.LAST_START_PAIR}) and the first 40 pairs are one unbroken stretch of the block", start_index <= 2 * server.LAST_START_PAIR),
        check("laptop relay: consecutive commands get consecutive recorded delays (in order, not shuffled)", np.allclose(used_ms, wanted_ms) and server.state["trace_position"] == 6),
    ]


def test_laptop_relay_custom_keeps_recorded_shape_and_counts_capped(server):
    connected_state(server, relay_on=True, relay_mode="laptop")
    server.state["relay_profile"], server.state["relay_delay_ms"] = "custom", 10.0
    trace_ms, block = server.pick_relay_trace("card_2")
    recorded_ms = np.array(block["hop_ms"])
    # custom = chosen median + distance from the block median, so the middle of the trace sits at the chosen 10 ms
    centred_ok = abs(float(np.median(trace_ms)) - 10.0) < 1e-6 or float(np.min(trace_ms)) == 0.0
    spread_ok = abs(float(np.std(trace_ms)) - float(np.std(recorded_ms))) < 0.5 or float(np.min(trace_ms)) == 0.0
    # the cap is counted: a trace with one 150 ms delay must count 1 capped command
    server.state["relay_trace_ms"], server.state["trace_position"], server.state["capped_commands"] = np.array([5.0, 150.0, 7.0]), 0, 0
    real_wait, real_send = server.hop_wait, server.send_card_command
    server.hop_wait = lambda delay_ms: None
    server.send_card_command = lambda apdu_hex, want_data=False: "R,1,1,0,0,9000"
    try:
        for _ in range(3):
            server.exchange(server.SELECT_PPSE_HEX, True)
    finally:
        server.hop_wait, server.send_card_command = real_wait, real_send
    no_steady_left = "relay_steady" not in server.state
    return [
        check(f"custom relay: median {float(np.median(trace_ms)):.2f} ms (chosen 10 ms), spread of the recorded block kept", centred_ok and spread_ok),
        check(f"custom relay: delays above {server.MAX_LAPTOP_RELAY_MS} ms are counted ({server.state['capped_commands']} of 3)", server.state["capped_commands"] == 1),
        check("the steady-delay option is gone from the server", no_steady_left),
    ]


def test_laptop_relay_replay_profiles(server):
    connected_state(server)
    client = server.app.test_client()
    client.post("/relay", json={"on": True, "mode": "laptop", "profile": "wifi"})
    wifi_set = server.state["relay_profile"] == "wifi"
    bad = client.post("/relay", json={"on": True, "mode": "laptop", "profile": "nonsense"}).status_code
    client.post("/relay", json={"on": True, "mode": "laptop"})
    back_to_custom = server.state["relay_profile"] == "custom"
    sizes = {name: len(blocks) for name, blocks in server.relay_blocks.items()}
    return [
        check(f"replay profiles: recorded blocks loaded {sizes}", all(size > 0 for size in sizes.values()) and sorted(sizes) == ["hotspot", "wifi"]),
        check("replay profiles: wifi can be chosen, an unknown profile is refused (400), custom is the default", wifi_set and bad == 400 and back_to_custom),
    ]


def test_below_range_is_relay_in_v2_and_uncertain_in_v1(server):
    card = server.frozen_params["cards"]["card_2"]
    fake = FakeSerial()
    response, _ = tap_with(server, pairs_on_line(server, "card_2", card["gap_lo"] - 3, 40), "card_2", ser=fake)
    data = response.get_json()
    return check(f"gap below card_2's range: V2 {data.get('verdict')} (want RELAY), V1 comparison {data['v1_comparison_only']['decision']} "
                 f"(want UNCERTAIN), OLED gets V,RELAY",
                 data.get("verdict") == "RELAY" and data["v1_comparison_only"]["decision"] == "UNCERTAIN"
                 and data["v2"]["gap_reason"] == "gap below the card's enrolled range" and fake.commands[-1] == "V,RELAY")


def test_unknown_card_abstains(server):
    card = server.frozen_params["cards"]["card_2"]
    fake = FakeSerial()
    response, _ = tap_with(server, pairs_on_line(server, "card_2", card["gap_lo"] - 3, 40), "unknown", ser=fake)
    data = response.get_json()
    return check(f"unknown card, same below-range pairs: {data.get('verdict')} (want NO_RELAY_SIGNS: no per-card regression-residual, nothing fired), OLED gets V,GENUINE, terminal action {data.get('terminal_action')}",
                 data.get("verdict") == "NO_RELAY_SIGNS" and data["v2"]["decision"] == "UNCERTAIN" and data["v2"]["gap_reason"] == "card has no per-card line (unknown card)"
                 and data.get("terminal_action") == "approve_pin_advised" and fake.commands[-1] == "V,GENUINE")


def test_card_6_abstains(server):
    card = server.frozen_params["cards"]["card_6"]
    response, _ = tap_with(server, pairs_on_line(server, "card_6", card["gap_lo"] - 3, 40), "card_6")
    data = response.get_json()
    return check(f"card_6 (no usable line), nothing fired: {data.get('verdict')} (want NO_RELAY_SIGNS, like an unknown card), terminal action {data.get('terminal_action')}",
                 data.get("verdict") == "NO_RELAY_SIGNS" and data["v2"]["decision"] == "UNCERTAIN"
                 and data["v2"]["gap_reason"] == "card marked timing-unprotected at freeze time" and data.get("terminal_action") == "approve_pin_advised")


def test_failed_pair_restarts_and_skips_the_next_pair(server):
    planned = pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 42)
    planned[6] = (999.0, 1999.0)   # the pair right after the failure must NOT be used
    fake = FakeSerial()
    response, _ = tap_with(server, planned, "card_2", failing_pairs={5}, ser=fake)
    data = response.get_json()
    return check(f"one failed pair: card restarted, next pair skipped, tap still decided ({data.get('verdict')})",
                 response.status_code == 200 and data["v2"]["baseline_ppse_ms"] < 100 and fake.commands.count("REACT") == 2)


def test_no_decision_paths_show_retry_on_oled(server):
    results = []
    fake = FakeSerial()
    response, _ = tap_with(server, pairs_on_line(server, "card_2", 20, 40), "card_2", failing_pairs={10, 11, 12}, ser=fake)
    results.append(check(f"3 failed pairs in a row: 503, no verdict, OLED ends on V,RETRY ({fake.commands[-1]})",
                         response.status_code == 503 and "verdict" not in response.get_json() and fake.commands[-1] == "V,RETRY"))
    fake = FakeSerial(react_works=False)
    response, _ = tap_with(server, pairs_on_line(server, "card_2", 20, 40), "card_2", ser=fake)
    results.append(check(f"card not found at the start: 503, no verdict, OLED ends on V,RETRY ({fake.commands[-1]})",
                         response.status_code == 503 and "verdict" not in response.get_json() and fake.commands[-1] == "V,RETRY"))
    gap = middle_gap(server, "card_2")
    planned = pairs_on_line(server, "card_2", gap, 15) + pairs_on_line(server, "card_2", gap, 25, shift_ms=5, seed=1)
    fake = FakeSerial()
    response, _ = tap_with(server, planned, "card_2", ser=fake)
    data = response.get_json()
    results.append(check(f"baseline that jumps 5 ms halfway: a verdict, not an error (changepoint z {data.get('changepoint_z')}, verdict {data.get('verdict')}), models still scored, never approved",
                         response.status_code == 200 and data.get("baseline_jump") is True and data.get("verdict") in ("RELAY", "UNCERTAIN")
                         and "ensemble" in data and fake.commands[-1] != "V,RETRY"))
    fake = FakeSerial()
    response, _ = tap_with(server, planned, "unknown", ser=fake)
    data = response.get_json()
    results.append(check(f"unknown card, baseline jumps halfway: {data.get('verdict')} (want RELAY or UNCERTAIN, never a clean GENUINE)",
                         data.get("baseline_jump") is True and data.get("verdict") in ("RELAY", "UNCERTAIN") and data.get("terminal_action") is None))
    return results


def test_firmware_04_gets_no_oled_commands(server):
    fake = FakeSerial(firmware="04")
    response, _ = tap_with(server, pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40), "card_2", ser=fake, firmware="04_reader")
    return check(f"firmware 04: tap decided ({response.get_json().get('verdict')}) and no V command sent",
                 response.status_code == 200 and not any(line.startswith("V,") for line in fake.commands))


def test_older_06_gets_ready_instead_of_new_screens(server):
    fake = FakeSerial(firmware="06_old")
    tap_with(server, pairs_on_line(server, "card_2", 20, 40), "card_2", failing_pairs={10, 11, 12}, ser=fake, oled_extra_screens=False)
    screens = [line for line in fake.commands if line.startswith("V,")]
    return check(f"older 06: READY is sent instead of MEASURING / RETRY ({screens})", screens == ["V,READY", "V,READY"])


def test_serial_loss_gives_json_error(server):
    scripted = ScriptedExchange([], raise_at_call=4, error=server.serial.SerialException("device disconnected"))
    response, _ = tap_with(server, [], "card_2", scripted=scripted)
    data = response.get_json(silent=True)
    return check(f"USB unplugged mid-tap: JSON 503 '{(data or {}).get('error', '')[:50]}...', reader marked disconnected",
                 response.status_code == 503 and data is not None and not server.state["hardware_connected"])


def test_hop_failure_gives_json_error(server):
    scripted = ScriptedExchange([], raise_at_call=3, error=TimeoutError("timed out"))
    connected_state(server, relay_on=True, relay_mode="real_hop", hop_connection=object())
    real_exchange = server.exchange
    server.exchange = scripted
    response = server.app.test_client().post("/tap", json={"card_id": "card_2"})
    server.exchange = real_exchange
    data = response.get_json(silent=True)
    return check(f"real hop times out mid-tap: JSON 503 '{(data or {}).get('error', '')[:45]}...', hop connection cleared",
                 response.status_code == 503 and data is not None and server.state["hop_connection"] is None)


def test_relay_on_without_hop_is_refused(server):
    connected_state(server, relay_on=True, relay_mode="real_hop", hop_connection=None)
    response = server.app.test_client().post("/tap", json={"card_id": "card_2"})
    return check("relay switch ON (real hop) with no hop connection: 503 before anything is measured",
                 response.status_code == 503 and server.state["ser"].commands == [])


def test_second_tap_while_busy_is_refused(server):
    connected_state(server)
    server.serial_lock.acquire()
    try:
        response = server.app.test_client().post("/tap", json={"card_id": "card_2"})
    finally:
        server.serial_lock.release()
    return check("a second /tap while one is running: 409", response.status_code == 409)


def test_progress_after_tap(server):
    tap_with(server, pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40), "card_2")
    progress = server.app.test_client().get("/progress").get_json()
    return check(f"/progress after a tap: {progress}", progress["baseline_done"] == 30 and progress["window_done"] == 10 and not progress["in_progress"])


def test_old_model_routes_are_gone(server):
    client = server.app.test_client()
    # 404, or 405 for a POST: the page's static-file route answers GET only, so nothing handles these any more
    return check("/models, /select_model and /enroll no longer exist (404 / 405)",
                 client.get("/models").status_code == 404 and client.post("/select_model", json={}).status_code in (404, 405)
                 and client.post("/enroll", json={}).status_code in (404, 405))


# ---------------------------------------------------------------- the exploratory cold-start card assessment (Appendix AQ)
def jittered_window(pairs, seed=5, sd_ms=6.0):
    # same median as before, but the 10 window pairs jitter like an uneven network relay
    sd_rule_ms = np.random.default_rng(seed).normal(0, sd_ms, 10)
    sd_rule_ms -= np.median(sd_rule_ms)
    return pairs[:30] + [(ppse_ms + extra_ms, aid_ms + extra_ms) for (ppse_ms, aid_ms), extra_ms in zip(pairs[30:40], sd_rule_ms)]


def test_enrolled_card_jitter_is_caught_by_the_ensemble(server):
    # a jittered window: the per-card check alone would not call it RELAY, the standard-deviation rule of the OR-ensemble does
    planned = jittered_window(pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40))
    response, _ = tap_with(server, planned, "card_2")
    data = response.get_json()
    official = server.gapline.decide(server.frozen_params, "card_2", planned[:30], planned[30:], "V2")
    return check(f"enrolled card_2, jittered window: verdict {data.get('verdict')} (want RELAY from the OR-ensemble), per-card check says {official['decision']}, "
                 f"standard-deviation rule fired {data['ensemble']['fired']['sd_rule']}, extra assessment not applied",
                 data.get("verdict") == "RELAY" and official["decision"] != "RELAY" and data["v2"] == official
                 and data["ensemble"]["fired"]["sd_rule"] and data["cold_start_check"]["applied"] is False)


def test_result_carries_the_ensemble(server):
    # every verdict shows what the OR-ensemble said, and a calm genuine tap fires none of its three layers
    planned = pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40)
    response, _ = tap_with(server, planned, "card_2")
    data = response.get_json()
    ensemble = data.get("ensemble", {})
    return check(f"result has an ensemble block with three layers ({sorted(ensemble.get('fired', {}))}), none fired on a calm tap, detector {data.get('detector')}",
                 sorted(ensemble.get("fired", {})) == ["pair_rf_model", "sd_rule", "window_rf_model"] and ensemble.get("any_fired") is False and data.get("detector") == "Hybrid detector")


def test_z_score_alone_does_not_vote(server):
    # Appendix AY (10 Nov 2026): the z-score rule is still worked out and shown, but it does not vote.
    # a calm tap on card_2 where only the z-score rule says RELAY (forced here) must stay GENUINE
    real_decide = server.gapline.decide

    def decide_with_z_fired(*args, **kwargs):
        answer = real_decide(*args, **kwargs)
        return {**answer, "same_session_fired": True, "z_same": 99.0, "decision": "RELAY"}

    server.gapline.decide = decide_with_z_fired
    try:
        planned = pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40)
        response, _ = tap_with(server, planned, "card_2")
        data = response.get_json()
    finally:
        server.gapline.decide = real_decide
    return check(f"z-score rule fires alone, gap genuine, ensemble quiet: verdict {data.get('verdict')} (want GENUINE), z shown {data['v2']['z_same']}",
                 data.get("verdict") == "GENUINE" and data["v2"]["same_session_fired"] is True and data["v2"]["gap_state"] == "genuine"
                 and data["ensemble"]["any_fired"] is False)


def test_unknown_card_gets_no_anomaly(server):
    fake = FakeSerial()
    response, _ = tap_with(server, pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40), "unknown", ser=fake)
    data = response.get_json()
    extra = data["cold_start_check"]
    return check(f"unknown card, calm tap: verdict {data.get('verdict')} (want NO_RELAY_SIGNS), extra {extra['outcome']} "
                 f"(want NO ANOMALY OBSERVED), OLED shows the official word ({fake.commands[-1]})",
                 data.get("verdict") == "NO_RELAY_SIGNS" and extra["outcome"] == "NO ANOMALY OBSERVED"
                 and extra["official_v2"]["decision"] == "UNCERTAIN" and fake.commands[-1] == "V,GENUINE")


def test_unknown_card_jitter_is_relay_from_the_ensemble(server):
    fake = FakeSerial()
    planned = jittered_window(pairs_on_line(server, "card_2", middle_gap(server, "card_2"), 40))
    response, _ = tap_with(server, planned, "unknown", ser=fake)
    data = response.get_json()
    extra = data["cold_start_check"]
    return check(f"unknown card, jittered window: verdict {data.get('verdict')} (want RELAY from the OR-ensemble; per-card check {data['v2']['decision']}), extra {extra['outcome']} "
                 f"(jitter {extra['checks']['ppse_jitter']['value_ms']:.2f} ms > {extra['checks']['ppse_jitter']['threshold_ms']:.2f}), "
                 f"OLED {fake.commands[-1]}",
                 data.get("verdict") == "RELAY" and data["v2"]["decision"] == "UNCERTAIN" and extra["outcome"] == "SUSPICIOUS TIMING" and fake.commands[-1] == "V,RELAY")


def test_unknown_card_relay_after_baseline(server):
    gap = middle_gap(server, "card_2")
    planned = pairs_on_line(server, "card_2", gap, 30) + pairs_on_line(server, "card_2", gap, 10, shift_ms=10, seed=1)
    response, _ = tap_with(server, planned, "unknown")
    data = response.get_json()
    return check(f"unknown card, window 10 ms slower: official {data.get('verdict')}, extra {data['cold_start_check']['outcome']} (both RELAY)",
                 data.get("verdict") == "RELAY" and data["cold_start_check"]["outcome"] == "RELAY")


def test_baseline_jump_with_and_without_jitter(server):
    results = []
    gap = middle_gap(server, "card_2")
    jumped = pairs_on_line(server, "card_2", gap, 15) + pairs_on_line(server, "card_2", gap, 25, shift_ms=5, seed=1)
    for planned, want, want_verdict in [(jumped, "INCONCLUSIVE", "UNCERTAIN"), (jittered_window(jumped), "SUSPICIOUS TIMING", "RELAY")]:
        fake = FakeSerial()
        response, _ = tap_with(server, planned, "unknown", ser=fake)
        data = response.get_json()
        extra = data.get("cold_start_check", {})
        results.append(check(f"baseline jumps, unknown card: verdict {data.get('verdict')} (want {want_verdict}), OLED {fake.commands[-1]}, "
                             f"extra {extra.get('outcome')} (want {want})",
                             response.status_code == 200 and data.get("verdict") == want_verdict and fake.commands[-1] == f"V,{want_verdict}"
                             and extra.get("outcome") == want and extra["official_v2"]["decision"] is None))
    return results


def test_failed_tap_is_inconclusive(server):
    response, _ = tap_with(server, pairs_on_line(server, "card_2", 20, 40), "unknown", failing_pairs={10, 11, 12})
    data = response.get_json()
    extra = data.get("cold_start_check", {})
    return check(f"unknown card, tap stopped after {data.get('pairs_collected')} pairs: 503, extra {extra.get('outcome')} (want INCONCLUSIVE)",
                 response.status_code == 503 and "verdict" not in data and extra.get("outcome") == "INCONCLUSIVE")


def test_demo_log_columns(server):
    import tempfile
    results = []
    result = {"card_id": "unknown", "detector": "Per-card regression-residual detector", "verdict": "UNCERTAIN", "ensemble": {"fired": {"pair_rf_model": False, "window_rf_model": False, "sd_rule": False}, "any_fired": False}, "v1_comparison_only": {"decision": "UNCERTAIN"},
              "v2": {"z_same": 0.1, "z_gap": None, "gap_reason": "card has no per-card line (unknown card)", "window_ppse_ms": 60.0,
                     "window_gap_ms": 25.0}, "changepoint_z": 0.2, "baseline_jump": False, "relay_routed": False, "relay_mode": None,
              "injected_delay_ms": None, "firmware": "06_oled", "library": "patched2",
              "cold_start_check": {"outcome": "NO ANOMALY OBSERVED", "checks": {"ppse_jitter": {"value_ms": 0.3}}}}
    real_root = server.project_root
    with tempfile.TemporaryDirectory() as temporary_folder:
        server.project_root = temporary_folder
        try:
            server.real_log_demo_tap(result)
            log_dir = os.path.join(temporary_folder, "data", "demo_runs")
            new_log = os.listdir(log_dir)[0]
            header = open(os.path.join(log_dir, new_log)).readline()
            results.append(check(f"demo log gets the extra outcome and jitter columns ({new_log})",
                                 "cold_start_outcome" in header and "ppse_jitter_ms" in header))
            # an old-layout log from earlier the same day must not get rows with more columns
            open(os.path.join(log_dir, new_log), "w").write("time,card_id,verdict\n")
            server.real_log_demo_tap(result)
            results.append(check("old-layout log of the same day is left alone; new rows go to *_with_assessment.csv",
                                 open(os.path.join(log_dir, new_log)).read() == "time,card_id,verdict\n"
                                 and any(name.endswith("_with_assessment.csv") for name in os.listdir(log_dir))))
        finally:
            server.project_root = real_root
    return results


def test_fast_mode(server):
    # fast mode: 10 baseline + 10 window pairs; only the 10 + 10 models decide, the 30 + 10 checks are not run
    results = []
    gap = middle_gap(server, "card_1")
    calm = pairs_on_line(server, "card_1", gap, 20)
    fake = FakeSerial()
    response, _ = tap_with(server, calm, "card_1", ser=fake, fast=True)
    data = response.get_json()
    results.append(check(f"fast mode, calm tap: verdict {data.get('verdict')} (want NO_RELAY_SIGNS), {len(data.get('pairs', []))} pairs (want 20), "
                         f"used {data.get('pairs_used')}, OLED {fake.commands[-1]}, per-card check not run: {data.get('v2', {}).get('gap_reason') == server.FAST_MODE_REASON}",
                         response.status_code == 200 and data.get("verdict") == "NO_RELAY_SIGNS" and len(data["pairs"]) == 20
                         and data["pairs_used"] == {"baseline": 10, "window": 10} and data["fast_mode"] is True
                         and fake.commands[-1] == "V,GENUINE" and data["v2"]["gap_reason"] == server.FAST_MODE_REASON))
    results.append(check(f"fast mode, progress totals are 10 + 10 (got {server.state['progress']['baseline_total']} + {server.state['progress']['window_total']})",
                         server.state["progress"]["baseline_total"] == 10 and server.state["progress"]["window_total"] == 10))
    slower = pairs_on_line(server, "card_1", gap, 10) + pairs_on_line(server, "card_1", gap, 10, shift_ms=10, seed=1)
    response, _ = tap_with(server, slower, "card_1", fast=True)
    data = response.get_json()
    results.append(check(f"fast mode, window 10 ms slower: verdict {data.get('verdict')} (want RELAY), fired {data['ensemble']['fired']}",
                         data.get("verdict") == "RELAY" and data["ensemble"]["any_fired"]))
    jumped = pairs_on_line(server, "card_1", gap, 5) + pairs_on_line(server, "card_1", gap, 15, shift_ms=5, seed=2)
    response, _ = tap_with(server, jumped, "card_1", fast=True)
    data = response.get_json()
    results.append(check(f"fast mode, baseline jumps halfway: verdict {data.get('verdict')} (want UNCERTAIN or RELAY, never approved), jump {data.get('baseline_jump')}",
                         data.get("verdict") in ("UNCERTAIN", "RELAY") and data["baseline_jump"] is True))
    response, _ = tap_with(server, pairs_on_line(server, "card_1", gap, 40), "card_1", fast=False)
    data = response.get_json()
    results.append(check(f"normal mode is unchanged: verdict {data.get('verdict')} (want GENUINE), pairs {len(data['pairs'])} (want 40), fast_mode {data.get('fast_mode')}",
                         data.get("verdict") == "GENUINE" and len(data["pairs"]) == 40 and data["fast_mode"] is False))
    return results


if __name__ == "__main__":
    server = load_server()
    results = []
    for test in [test_connect_closes_stale_handle, test_connect_detects_each_firmware, test_connect_refuses_other_library,
                 test_connect_reports_boot_errors, test_real_exchange_uses_its_own_request_id, test_late_reply_is_skipped_not_misread,
                 test_firmware_06_source_supports_every_server_command, test_firmware_04_untouched_and_library_patched2,
                 test_tap_refuses_when_not_connected, test_tap_refuses_bad_card_id, test_dashboard_served_at_root,
                 test_auto_detects_the_extra_byte, test_genuine_tap_relay_off_and_oled_order,
                 test_relay_on_goes_through_relay_from_the_first_pair, test_laptop_relay_replays_recorded_blocks_in_order,
                 test_laptop_relay_custom_keeps_recorded_shape_and_counts_capped,
                 test_laptop_relay_replay_profiles,
                 test_below_range_is_relay_in_v2_and_uncertain_in_v1,
                 test_unknown_card_abstains, test_card_6_abstains, test_failed_pair_restarts_and_skips_the_next_pair,
                 test_no_decision_paths_show_retry_on_oled, test_firmware_04_gets_no_oled_commands,
                 test_older_06_gets_ready_instead_of_new_screens, test_serial_loss_gives_json_error, test_hop_failure_gives_json_error,
                 test_relay_on_without_hop_is_refused, test_second_tap_while_busy_is_refused, test_progress_after_tap,
                 test_old_model_routes_are_gone, test_enrolled_card_jitter_is_caught_by_the_ensemble, test_result_carries_the_ensemble, test_z_score_alone_does_not_vote, test_unknown_card_gets_no_anomaly,
                 test_unknown_card_jitter_is_relay_from_the_ensemble, test_unknown_card_relay_after_baseline,
                 test_baseline_jump_with_and_without_jitter, test_failed_tap_is_inconclusive, test_demo_log_columns, test_fast_mode]:
        outcome = test(server)
        results += outcome if isinstance(outcome, list) else [outcome]
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)
