# Tests for the console server's tamper-evident log and for the "no card number anywhere" rule. Same style as demo/proxima_pay/test_server.py:
#   python demo/vt_console/test_console.py
# What they check:
#   1. the security log is a hash chain: untouched it verifies, and an edited line, a removed line and an inserted line are each found;
#   2. no 13 to 19 digit number (the length of a card number) is written in the demo logs or in the saved incident files;
#   3. the detector files and model files are still the ones the config pins (nothing in the detector changed).
# What they cannot check: that someone with file access did not rebuild the whole chain (keep a copy of the latest fingerprint to notice that),
# or anything about a real card number that is written in some other format.

import os
import re
import sys
import json
import glob
import shutil
import hashlib
import tempfile
import importlib.util

here = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.join(here, "..", "..")

# the console keeps its private files in the user folder; point it at a temporary one so the real files are never touched
temporary_home = tempfile.mkdtemp(prefix="proxima_console_test_")
os.environ["USERPROFILE"] = temporary_home
os.environ["HOME"] = temporary_home
spec = importlib.util.spec_from_file_location("console_server", os.path.join(here, "server.py"))
console = importlib.util.module_from_spec(spec)
spec.loader.exec_module(console)


def check(label, condition):
    print(("PASS " if condition else "FAIL ") + label)
    return bool(condition)


def fresh_log(lines):
    log_path = os.path.join(console.private_folder, "security.log")
    if os.path.exists(log_path):
        os.remove(log_path)
    for number in range(lines):
        console.security_event("test event", "tester@example.test", f"line {number}")
    return log_path


def test_chain():
    results = []
    log_path = fresh_log(6)
    intact, message = console.verify_security_log(log_path)
    results.append(check("an untouched log of 6 lines verifies", intact))

    original = open(log_path, encoding="utf-8").read().split("\n")
    # 1. edit one old line
    edited = list(original)
    edited[2] = edited[2].replace("line 2", "line 99")
    open(log_path, "w", encoding="utf-8").write("\n".join(edited))
    intact, message = console.verify_security_log(log_path)
    results.append(check(f"an edited line is found ({message[:60]})", not intact and "Line 3" in message))

    # 2. remove a line from the middle
    removed = original[:2] + original[3:]
    open(log_path, "w", encoding="utf-8").write("\n".join(removed))
    intact, message = console.verify_security_log(log_path)
    results.append(check(f"a removed line is found ({message[:60]})", not intact))

    # 3. insert a forged line without a fingerprint
    forged = original[:3] + [json.dumps({"time": "2026-01-01 00:00:00", "who": "x", "action": "forged", "detail": ""})] + original[3:]
    open(log_path, "w", encoding="utf-8").write("\n".join(forged))
    intact, message = console.verify_security_log(log_path)
    results.append(check(f"a forged line is found ({message[:60]})", not intact))

    # 4. old lines from before the chain existed are counted but do not break it
    old_style = json.dumps({"time": "2026-11-01 10:00:00", "who": "a", "action": "signed in", "detail": ""})
    open(log_path, "w", encoding="utf-8").write(old_style + "\n" + "\n".join(original))
    intact, message = console.verify_security_log(log_path)
    results.append(check("older lines written before the chain began do not break it", intact and "1 older" in message))
    return results


def test_no_card_numbers():
    results = []
    pattern = re.compile(r"(?<![\d.])\d{13,19}(?![\d.])")   # not part of a decimal number such as 11.102050000000006
    # timestamps such as 20261105155447 (14 digits) are session ids, not card numbers: they are written as yyyymmdd_hhmmss with an underscore
    for folder, label in [(os.path.join(project_root, "data", "demo_runs"), "demo logs"), (os.path.join(console.private_folder), "console private folder")]:
        found = []
        for path in glob.glob(os.path.join(folder, "*")):
            if not os.path.isfile(path) or path.endswith((".png", ".pyc")):
                continue
            with open(path, encoding="utf-8", errors="ignore") as text_file:
                for number, line in enumerate(text_file, start=1):
                    if pattern.search(re.sub(r"[0-9a-f]{64}", "", line)):   # the 64-character fingerprints of the log chain are not card numbers
                        found.append(f"{os.path.basename(path)}:{number}")
        results.append(check(f"no 13 to 19 digit number in the {label}" + (f" (found: {found[:3]})" if found else ""), not found))
    return results


def test_detector_not_changed():
    results = []
    config = json.load(open(os.path.join(project_root, "models", "ensemble_config.json")))
    hashes = config.get("files_sha256") or {}
    pinned = {}
    for name, value in (hashes.items() if isinstance(hashes, dict) else []):
        pinned[name] = value
    if not pinned:
        results.append(check("the model config lists the pinned file hashes", False))
        return results
    for name, expected in pinned.items():
        path = os.path.join(project_root, "models", name)
        actual = hashlib.sha256(open(path, "rb").read()).hexdigest() if os.path.exists(path) else "missing"
        results.append(check(f"{name} matches the hash pinned in the config", actual == expected))
    return results


if __name__ == "__main__":
    all_results = test_chain() + test_no_card_numbers() + test_detector_not_changed()
    shutil.rmtree(temporary_home, ignore_errors=True)
    print(f"\n{sum(all_results)}/{len(all_results)} passed")
    sys.exit(0 if all(all_results) else 1)
