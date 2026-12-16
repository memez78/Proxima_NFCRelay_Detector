# The one place where the per-card regression-residual detector (the "gap line") decides. "V2" is the official version, "V1" the earlier comparison version.
# The live demo (demo/proxima_pay/server.py), the tests and the final notebook all import this file,
# so there is only one copy of the rule in use.
#
# It follows the frozen research code line by line:
#   research/card_regression/frozen/frozen_detector.py     (V1: decide, z_same, z_gap, mad)
#   research/card_regression/frozen/frozen_detector_v2.py  (V2: decide)
# Those frozen files are NOT changed and NOT imported here (they run research code when imported).
# detector/test_card_regression_detector.py checks that this file gives the same answer as the frozen code.
#
# Inputs are lists of (ppse_ms, aid_ms) pairs, timed on the laptop clock (rtt_total_us / 1000 in the data).

import hashlib
import json
import os
import numpy as np

BASELINE_PAIRS = 30   # frozen BASE
WINDOW_PAIRS = 10     # frozen K
MAD_FLOOR_MS = 0.1    # frozen max(mad, 0.1)

project_root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
FROZEN_PARAMS_PATH = os.path.join(project_root, "research", "card_regression", "frozen", "frozen_params.json")
FROZEN_PARAMS_SHA256 = "4f0bb75b514faa45787bff16fa6ff97b37bc2b7491a2e4551d4cf0224a921c08"   # recorded at freeze time


def load_frozen_params(path=FROZEN_PARAMS_PATH):
    # refuse to run on a changed parameter file, so the live app can never drift from the frozen numbers
    with open(path, "rb") as params_file:
        raw_bytes = params_file.read()
    if hashlib.sha256(raw_bytes).hexdigest() != FROZEN_PARAMS_SHA256:
        raise ValueError(f"{path} does not match the frozen hash - refusing to use it.")
    return json.loads(raw_bytes)


def robust_spread(values_ms):
    # frozen mad(): 1.4826 x median absolute deviation
    values_ms = np.asarray(values_ms, dtype=float)
    return 1.4826 * np.median(np.abs(values_ms - np.median(values_ms)))


def check_pairs(pairs, how_many, name):
    # the frozen method always uses exactly 30 baseline pairs and 10 window pairs of real, positive times
    pairs_array = np.asarray(pairs, dtype=float)
    if pairs_array.ndim != 2 or pairs_array.shape != (how_many, 2):
        raise ValueError(f"{name} must be {how_many} (ppse_ms, aid_ms) pairs, got shape {pairs_array.shape}")
    if not np.all(np.isfinite(pairs_array)) or np.any(pairs_array <= 0):
        raise ValueError(f"{name} has a missing, infinite or non-positive time")
    return pairs_array


def decide(params, card_id, baseline_pairs, window_pairs, version="V2"):
    """Returns a dict with the decision (GENUINE / RELAY / UNCERTAIN) and the numbers behind it.
    version "V2" is the official detector; "V1" is only the comparison baseline."""
    if version not in ("V1", "V2"):
        raise ValueError("version must be V1 or V2")
    baseline = check_pairs(baseline_pairs, BASELINE_PAIRS, "baseline")
    window = check_pairs(window_pairs, WINDOW_PAIRS, "window")

    # same-session z-score rule (frozen z_same). It is computed and shown; in the live app it does not vote
    z_ppse = (np.median(window[:, 0]) - np.median(baseline[:, 0])) / max(robust_spread(baseline[:, 0]), MAD_FLOOR_MS)
    z_aid = (np.median(window[:, 1]) - np.median(baseline[:, 1])) / max(robust_spread(baseline[:, 1]), MAD_FLOOR_MS)
    z_same = (z_ppse + z_aid) / 2

    card = params["cards"].get(card_id)   # None = a card with no enrolled line
    same_session_threshold = card["T_same"] if card else params["T_same_newcard"]
    same_session_fired = bool(z_same > same_session_threshold)

    # per-card gap line (the layer that votes): gap = AID - PPSE of each pair, then the median over the window (frozen w.gap.median())
    window_gap_ms = float(np.median(window[:, 1] - window[:, 0]))
    window_ppse_ms = float(np.median(window[:, 0]))
    z_gap = None
    if card is None or card["timing_unprotected"]:
        gap_state = "abstain"
    elif window_gap_ms < card["gap_lo"]:
        gap_state = "relay" if version == "V2" else "abstain"   # the ONLY rule where V2 differs from V1
    elif window_gap_ms > card["gap_hi"]:
        gap_state = "abstain"
    else:
        # frozen z_gap(): how far the PPSE level sits above this card's line
        z_gap = (window_ppse_ms - (card["slope"] * window_gap_ms + card["icept"])) / card["sd_line"]
        gap_state = "relay" if z_gap > card["T_gap"] else "genuine"

    if same_session_fired or gap_state == "relay":
        decision = "RELAY"
    elif gap_state == "abstain":
        decision = "UNCERTAIN"
    else:
        decision = "GENUINE"

    # why the gap layer abstained or fired, in words, so the screen never has to guess
    if card is None:
        gap_reason = "card has no per-card line (unknown card)"
    elif card["timing_unprotected"]:
        gap_reason = "card marked timing-unprotected at freeze time"
    elif window_gap_ms < card["gap_lo"]:
        gap_reason = "gap below the card's enrolled range"
    elif window_gap_ms > card["gap_hi"]:
        gap_reason = "gap above the card's enrolled range"
    else:
        gap_reason = "gap inside the card's enrolled range"

    return {
        "decision": decision, "version": version, "card_id": card_id,
        "same_session_fired": same_session_fired, "z_same": float(z_same), "same_session_threshold": float(same_session_threshold),
        "gap_state": gap_state, "gap_reason": gap_reason, "z_gap": None if z_gap is None else float(z_gap),
        "gap_threshold": None if card is None else float(card["T_gap"]),
        "window_ppse_ms": window_ppse_ms, "window_aid_ms": float(np.median(window[:, 1])), "window_gap_ms": window_gap_ms,
        "baseline_ppse_ms": float(np.median(baseline[:, 0])), "baseline_aid_ms": float(np.median(baseline[:, 1])),
        "gap_lo_ms": None if card is None else float(card["gap_lo"]), "gap_hi_ms": None if card is None else float(card["gap_hi"]),
    }
