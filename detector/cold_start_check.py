# Extra assessment for a card WITHOUT a usable per-card regression-residual (unknown card, or card_6 which is timing-unprotected).
# EXPLORATORY, not part of Per-card regression-residual detector. It never changes the official V2 verdict: it only adds a second, labelled answer.
# Research and numbers: docs/trial_log.md Appendix AP and AQ, scripts in research/cold_start_assessment/.
#
# Outcomes:
#   RELAY               - the frozen V2 function said RELAY (here that is layer 1, the same-tap z-score check).
#                         Since 10 Nov 2026 (Appendix AY) the z-score rule no longer votes in the live verdict, so this panel's
#                         RELAY is a second, exploratory opinion; the verdict comes from the per-card check and the OR-ensemble.
#   SUSPICIOUS TIMING   - V2 did not say RELAY, but the PPSE times in the window jitter more than genuine cards do
#   NO ANOMALY OBSERVED - 40 good pairs, stable baseline, no check fired. NOT proof that the card is genuine
#   INCONCLUSIVE        - too few good pairs, or the baseline jumped and nothing else backs up a relay
#
# Inputs are the tap's (ppse_ms, aid_ms) pairs in the order they were measured, laptop clock, like card_regression_detector.py.

import numpy as np
import card_regression_detector as gapline

# PPSE jitter limit: 98th percentile of the SD of PPSE in 1635 genuine 10-pair windows (182 reference sessions, all six
# cards, windows after each session's first 30 genuine pairs). Re-derived by research/cold_start_assessment/derive_jitter_limit.py
# into jitter_limit.json. "2 %" is only the calibration target on those windows, NOT a measured false-alarm rate on new cards.
JITTER_LIMIT_MS = 2.103326784238766
JITTER_CALIBRATION = "98th percentile of genuine calibration windows (2 % development target, not an achieved false-alarm rate)"

LIMITATIONS = [
    "Exploratory: not part of Per-card regression-residual detector. The jitter limit was set on development data and has not been tested on new cards.",
    "NO ANOMALY OBSERVED is not proof that the card is genuine or safe.",
    "A steady (constant) relay present from the first exchange cannot be detected without this card's profile: "
    "the same-tap check sees no shift and a constant delay adds no jitter.",
    "On development data the jitter check false-alarmed more on noisy cards (card_3 at 23 mm, card_5 at 5 and 23 mm) "
    "and caught Wi-Fi hops less often than hotspot hops.",
    "Tested only with software delays and LAN hops, never a radio relay.",
]


def ppse_jitter_ms(window_pairs):
    # sample SD (ddof 1) of the 10 PPSE times in the window, same as pandas .std() used in Appendix AP
    return float(np.std(np.asarray(window_pairs, dtype=float)[:, 0], ddof=1))


def gap_line_status(params, card_id):
    card = params["cards"].get(card_id)
    if card is None:
        return False, "card has no per-card line (unknown card)"
    if card["timing_unprotected"]:
        return False, "card marked timing-unprotected at freeze time"
    return True, "card has a per-card line"


def assess(params, card_id, pairs, changepoint_z, changepoint_threshold):
    """pairs = every good pair of the tap in order (may be fewer than 40 if the tap failed).
    changepoint_z = the server's baseline-jump score on the first 30 PPSE times (None if there were not 30 pairs)."""
    gap_line_available, gap_line_reason = gap_line_status(params, card_id)
    if gap_line_available:
        # enrolled card with a per-card regression-residual: the official V2 result is the whole answer, nothing extra is added
        return {"applied": False, "card_id": card_id,
                "reason": "This card has a per-card line, so the official Per-card regression-residual detector result is used on its own."}

    needed_pairs = gapline.BASELINE_PAIRS + gapline.WINDOW_PAIRS
    tap_pairs = np.asarray(pairs, dtype=float).reshape(-1, 2)[:needed_pairs]
    enough_pairs = len(tap_pairs) == needed_pairs and np.all(np.isfinite(tap_pairs)) and np.all(tap_pairs > 0)
    baseline_jumped = changepoint_z is not None and changepoint_z > changepoint_threshold

    checks = {
        "same_session": {"available": False, "value_z": None, "fired": False,
                         "threshold_z": params["cards"][card_id]["T_same"] if card_id in params["cards"] else params["T_same_newcard"],
                         "used_for_outcome": False, "source": "official Per-card regression-residual detector layer 1 (window vs this tap's own baseline)"},
        "ppse_jitter": {"available": False, "value_ms": None, "threshold_ms": JITTER_LIMIT_MS, "fired": False,
                         "window": f"pairs {gapline.BASELINE_PAIRS + 1}-{needed_pairs} (the first pair after the card restart is never in it)",
                         "calibration": JITTER_CALIBRATION, "exploratory": True},
        "baseline_jump": {"available": changepoint_z is not None, "value_z": None if changepoint_z is None else float(changepoint_z),
                          "threshold_z": changepoint_threshold, "jumped": bool(baseline_jumped),
                          "source": "live-only server gate (Appendix AG), not part of Per-card regression-residual detector"},
        "gap_line": {"available": False, "reason": gap_line_reason},
    }
    quality = {"pairs_collected": int(len(np.asarray(pairs, dtype=float).reshape(-1, 2))), "pairs_needed": needed_pairs,
               "enough_pairs": bool(enough_pairs), "baseline_stable": None if changepoint_z is None else not baseline_jumped}
    official_v2 = {"decision": None, "status": ""}
    reasons = []

    if not enough_pairs:
        official_v2["status"] = "not reached: the tap did not give 40 good pairs"
        outcome = "INCONCLUSIVE"
        reasons.append(f"Only {quality['pairs_collected']} good pairs of {needed_pairs}: not enough to measure anything.")
    else:
        baseline, window = tap_pairs[:gapline.BASELINE_PAIRS], tap_pairs[gapline.BASELINE_PAIRS:]
        v2 = gapline.decide(params, card_id, baseline, window, "V2")   # the unchanged official function, same inputs as the server
        sd_rule_ms = ppse_jitter_ms(window)
        jitter_fired = sd_rule_ms > JITTER_LIMIT_MS
        # card_6 keeps its own frozen T_same, an unknown card gets T_same_newcard: read the limit V2 really used
        checks["same_session"].update(available=True, value_z=v2["z_same"], threshold_z=v2["same_session_threshold"],
                                      fired=v2["same_session_fired"])
        checks["ppse_jitter"].update(available=True, value_ms=sd_rule_ms, fired=bool(jitter_fired))

        if baseline_jumped:
            # the server gives no official verdict on a jumping baseline; the same-tap value is shown as evidence only
            official_v2["status"] = "withheld: the baseline jumped (live gate), so the server gives no official verdict"
            if jitter_fired:
                outcome = "SUSPICIOUS TIMING"
                reasons.append(f"The baseline jumped (z {changepoint_z:.2f} > {changepoint_threshold}) and the window PPSE times "
                               f"jitter {sd_rule_ms:.2f} ms > {JITTER_LIMIT_MS:.2f} ms. Both fit a relay with an uneven delay; "
                               f"a card moved during the tap could also cause them.")
            else:
                outcome = "INCONCLUSIVE"
                reasons.append(f"The baseline jumped (z {changepoint_z:.2f} > {changepoint_threshold}) but the window jitter "
                               f"{sd_rule_ms:.2f} ms is within the limit, so nothing else backs up a relay. A jump alone is not proof.")
        else:
            checks["same_session"]["used_for_outcome"] = True
            official_v2.update(decision=v2["decision"], status="decided")
            if v2["decision"] == "RELAY":
                outcome = "RELAY"
                reasons.append(f"The same-tap z-score check fired: shift z {v2['z_same']:.2f} > {v2['same_session_threshold']:.2f}. "
                               f"Exploratory only: the z-score rule does not vote in the live verdict (Appendix AY).")
            elif jitter_fired:
                outcome = "SUSPICIOUS TIMING"
                reasons.append(f"The same-tap z-score check did not fire (frozen V2 says {v2['decision']}), but the window PPSE times jitter "
                               f"{sd_rule_ms:.2f} ms > {JITTER_LIMIT_MS:.2f} ms, more than genuine cards usually do.")
            else:
                outcome = "NO ANOMALY OBSERVED"
                reasons.append(f"40 good pairs, stable baseline; same-tap shift z {v2['z_same']:.2f} <= {v2['same_session_threshold']:.2f} "
                               f"and jitter {sd_rule_ms:.2f} ms <= {JITTER_LIMIT_MS:.2f} ms. No check fired.")
        if v2["decision"] == "UNCERTAIN" and not baseline_jumped:
            reasons.append(f"Official V2 says UNCERTAIN because its per-card regression-residual layer abstained: {gap_line_reason}.")

    return {"applied": True, "card_id": card_id, "label": "Exploratory cold-start card assessment (not part of Per-card regression-residual detector)",
            "outcome": outcome, "official_v2": official_v2, "checks": checks, "measurement_quality": quality,
            "reasons": reasons, "limitations": LIMITATIONS}
