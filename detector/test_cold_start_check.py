# Tests for detector/cold_start_check.py (the exploratory cold-start card assessment, Appendix AQ).
# They check the LOGIC with chosen numbers and with a few recorded development taps. They do not and cannot show how
# well it works on new cards or on real hardware: no physical test is claimed here.
#
# Run:   python detector/test_cold_start_check.py

import os
import sys
import json
import hashlib
import numpy as np
import pandas as pd

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import card_regression_detector as gapline
import cold_start_check as extra

project_root = os.path.join(here, "..")
params = gapline.load_frozen_params()
GATE_LIMIT = 3.0   # server.py ENROLL_CHANGEPOINT_THRESHOLD
STABLE_Z = 0.3     # a calm baseline-jump score


def check(label, condition):
    print(("PASS " if condition else "FAIL ") + label)
    return bool(condition)


def sha256_of(relative_path):
    return hashlib.sha256(open(os.path.join(project_root, relative_path), "rb").read()).hexdigest()


def genuine_tap(seed=0, level_ms=60.0, gap_ms=25.0, noise_ms=0.3, how_many=40):
    # steady genuine-looking pairs: small noise around one level, like a card resting on the reader
    random_numbers = np.random.default_rng(seed)
    ppse_ms = level_ms + random_numbers.normal(0, noise_ms, how_many)
    aid_ms = ppse_ms + gap_ms + random_numbers.normal(0, noise_ms, how_many)
    return np.column_stack([ppse_ms, aid_ms])


def test_files_unchanged():
    # hashes recorded on 2026-10-30 before this module was written; frozen_params also checked by load_frozen_params()
    # 2026-11-15: hash updated again (council 19: comment and reason-string wording only, logic unchanged, checked by diff)
    # 2026-11-03: hash updated after the rename (2026-11-03 later: per-card regression -> per-card regression-residual, checked by reversing the words: the old hash comes back); only comments, the folder name in the params path and two display words changed (logic unchanged, checked by diff)
    expected = {"detector/card_regression_detector.py": "a854af441a371e033e8af9716223dccd0b787ff7f1ecdb9ebfa0175f34e8cdc4",
                "research/card_regression/frozen/frozen_detector.py": "afdc3228fde7a64b2e14cf5e4efaafbc6dcb08f5ddba19dfa52667eee85288d4",
                "research/card_regression/frozen/frozen_detector_v2.py": "ac248dc394917dd8310c2160a3d27c25cffa7c9e3f65587935a5288dadf4ad0b",
                "research/card_regression/frozen/frozen_params.json": "4f0bb75b514faa45787bff16fa6ff97b37bc2b7491a2e4551d4cf0224a921c08",
                "firmware/04_reader_firmware/04_reader_firmware.ino": "3a63aa228ee2d07c2e1828d8a4dfdfa73ca22ba6ec5b80dd6100cd825c48fbe5"}
    return [check(f"{path} unchanged (sha256)", sha256_of(path) == digest) for path, digest in expected.items()]


def test_limit_matches_derivation():
    record = json.load(open(os.path.join(project_root, "research", "cold_start_assessment", "jitter_limit.json")))
    return check(f"jitter limit {extra.JITTER_LIMIT_MS:.4f} ms = derived 98th percentile {record['limit_ms']:.4f} ms "
                 f"({record['windows']} windows, {record['sessions']} sessions, cards {len(record['cards'])})",
                 extra.JITTER_LIMIT_MS == record["limit_ms"] and record["quantile"] == 0.98 and record["windows"] == 1635)


def test_enrolled_card_untouched():
    results = []
    for card_id in ["card_1", "card_2", "card_3", "card_4", "card_5"]:
        answer = extra.assess(params, card_id, genuine_tap(), STABLE_Z, GATE_LIMIT)
        results.append(check(f"{card_id} has a per-card regression-residual: assessment not applied, official V2 used alone", answer["applied"] is False))
    return results


def test_genuine_gives_no_anomaly():
    answer = extra.assess(params, "unknown", genuine_tap(), STABLE_Z, GATE_LIMIT)
    jitter = answer["checks"]["ppse_jitter"]
    return check(f"unknown card, calm genuine-like tap: {answer['outcome']} (want NO ANOMALY OBSERVED), official V2 "
                 f"{answer['official_v2']['decision']}, jitter {jitter['value_ms']:.2f} ms",
                 answer["outcome"] == "NO ANOMALY OBSERVED" and answer["official_v2"]["decision"] == "UNCERTAIN"
                 and not jitter["fired"] and answer["checks"]["gap_line"]["available"] is False)


def test_same_session_relay_kept():
    tap = genuine_tap()
    tap[30:] += 10.0   # relay switched on after the baseline
    answer = extra.assess(params, "unknown", tap, STABLE_Z, GATE_LIMIT)
    return check(f"window 10 ms slower than the baseline: {answer['outcome']} (want RELAY = official V2 {answer['official_v2']['decision']})",
                 answer["outcome"] == "RELAY" and answer["official_v2"]["decision"] == "RELAY" and answer["checks"]["same_session"]["fired"])


def test_jitter_gives_suspicious_without_changing_v2():
    tap = genuine_tap()
    random_numbers = np.random.default_rng(5)
    sd_rule_ms = random_numbers.normal(0, 6.0, 10)
    sd_rule_ms -= np.median(sd_rule_ms)   # same median, so the same-tap check sees no shift
    tap[30:, 0] += sd_rule_ms
    tap[30:, 1] += sd_rule_ms
    answer = extra.assess(params, "unknown", tap, STABLE_Z, GATE_LIMIT)
    official = gapline.decide(params, "unknown", tap[:30], tap[30:], "V2")
    return check(f"jittered window, same median: {answer['outcome']} (want SUSPICIOUS TIMING), official V2 stays {official['decision']}",
                 answer["outcome"] == "SUSPICIOUS TIMING" and official["decision"] == "UNCERTAIN"
                 and answer["official_v2"]["decision"] == "UNCERTAIN" and answer["checks"]["ppse_jitter"]["fired"])


def test_constant_delay_from_first_pair_not_claimed():
    tap = genuine_tap() + 10.0   # every pair 10 ms slower: a steady relay from the first exchange
    answer = extra.assess(params, "unknown", tap, STABLE_Z, GATE_LIMIT)
    return check(f"constant 10 ms on all 40 pairs: {answer['outcome']} (want NO ANOMALY OBSERVED, jitter not fired), "
                 f"limitation about steady relays listed",
                 answer["outcome"] == "NO ANOMALY OBSERVED" and not answer["checks"]["ppse_jitter"]["fired"]
                 and any("steady (constant) relay" in text for text in answer["limitations"]))


def test_baseline_jump():
    results = []
    calm_tap = genuine_tap()
    calm_tap[30:] += 10.0   # even a big same-tap shift must not become RELAY when the server withholds the verdict
    answer = extra.assess(params, "unknown", calm_tap, 5.0, GATE_LIMIT)
    results.append(check(f"baseline jumped, window calm: {answer['outcome']} (want INCONCLUSIVE, never RELAY), official withheld",
                         answer["outcome"] == "INCONCLUSIVE" and answer["official_v2"]["decision"] is None
                         and answer["checks"]["baseline_jump"]["jumped"] and answer["measurement_quality"]["baseline_stable"] is False))
    jittered_tap = genuine_tap()
    jittered_tap[30:, 0] += np.random.default_rng(6).normal(0, 6.0, 10)
    answer = extra.assess(params, "unknown", jittered_tap, 5.0, GATE_LIMIT)
    results.append(check(f"baseline jumped and window jitters: {answer['outcome']} (want SUSPICIOUS TIMING), official withheld",
                         answer["outcome"] == "SUSPICIOUS TIMING" and answer["official_v2"]["decision"] is None))
    return results


def test_too_few_pairs():
    results = []
    answer = extra.assess(params, "unknown", genuine_tap(how_many=25), None, GATE_LIMIT)
    results.append(check(f"25 good pairs: {answer['outcome']} (want INCONCLUSIVE), checks unavailable",
                         answer["outcome"] == "INCONCLUSIVE" and not answer["checks"]["ppse_jitter"]["available"]
                         and answer["measurement_quality"]["pairs_collected"] == 25))
    broken_tap = genuine_tap()
    broken_tap[35, 0] = np.nan
    answer = extra.assess(params, "unknown", broken_tap, STABLE_Z, GATE_LIMIT)
    results.append(check(f"a missing time in the tap: {answer['outcome']} (want INCONCLUSIVE)", answer["outcome"] == "INCONCLUSIVE"))
    return results


def test_first_pair_excluded():
    results = []
    clean_tap = genuine_tap()
    spiked_tap = clean_tap.copy()
    spiked_tap[0] += 15.0    # power-up cost of the first command after the card restart (LEDGER L6)
    spiked_tap[29] += 15.0   # last baseline pair: still not in the window
    clean = extra.assess(params, "unknown", clean_tap, STABLE_Z, GATE_LIMIT)
    spiked = extra.assess(params, "unknown", spiked_tap, STABLE_Z, GATE_LIMIT)
    results.append(check(f"spikes on pairs 1 and 30 do not touch the jitter ({spiked['checks']['ppse_jitter']['value_ms']:.3f} = "
                         f"{clean['checks']['ppse_jitter']['value_ms']:.3f} ms), outcome {spiked['outcome']}",
                         spiked["checks"]["ppse_jitter"]["value_ms"] == clean["checks"]["ppse_jitter"]["value_ms"]
                         and spiked["outcome"] == "NO ANOMALY OBSERVED"))
    window_spike = clean_tap.copy()
    window_spike[30] += 15.0  # pair 31 IS in the window
    answer = extra.assess(params, "unknown", window_spike, STABLE_Z, GATE_LIMIT)
    results.append(check(f"a spike on pair 31 is in the window: jitter {answer['checks']['ppse_jitter']['value_ms']:.2f} ms",
                         answer["checks"]["ppse_jitter"]["value_ms"] > clean["checks"]["ppse_jitter"]["value_ms"] + 1))
    results.append(check("jitter formula = sample SD (ddof 1) of PPSE, pairs 31-40",
                         abs(extra.ppse_jitter_ms(clean_tap[30:40]) - pd.Series(clean_tap[30:40, 0]).std()) < 1e-12))
    return results


def test_jitter_never_changes_v2():
    # 600 random taps: shifts, jitter, card_6 and unknown. The official decision inside the assessment is always the
    # untouched gapline.decide() answer, and RELAY appears only when V2 itself says RELAY.
    random_numbers = np.random.default_rng(11)
    mismatches = 0
    relay_without_v2 = 0
    outcomes = {}
    for i in range(600):
        card_id = ["unknown", "card_6"][i % 2]
        tap = genuine_tap(seed=i, level_ms=random_numbers.uniform(40, 90), noise_ms=random_numbers.uniform(0.1, 4.0))
        tap[30:] += random_numbers.choice([0.0, 0.5, 2.0, 10.0])
        answer = extra.assess(params, card_id, tap, STABLE_Z, GATE_LIMIT)
        official = gapline.decide(params, card_id, tap[:30], tap[30:], "V2")
        mismatches += answer["official_v2"]["decision"] != official["decision"]
        relay_without_v2 += answer["outcome"] == "RELAY" and official["decision"] != "RELAY"
        outcomes[answer["outcome"]] = outcomes.get(answer["outcome"], 0) + 1
    return check(f"600 random taps: official V2 inside the assessment = gapline.decide every time ({mismatches} differ), "
                 f"RELAY only when V2 says RELAY ({relay_without_v2} not); outcomes {outcomes}",
                 mismatches == 0 and relay_without_v2 == 0 and len(outcomes) >= 3)


def test_recorded_development_taps():
    # recorded taps (development data, the limit came from overlapping data, so this is a consistency check, NOT validation):
    # genuine contiguous sessions and the real network hop present from the first pair
    sys.path.insert(0, os.path.join(project_root, "research", "card_regression", "frozen"))
    import frozen_detector as fd
    noise_ms = 0.439   # server.py ENROLL_POPULATION_NOISE_MS
    counts = {"genuine": {}, "hop from first pair": {}}
    taps = []
    for _, session in fd.load_sessions(["data/test_only/new_test_2026_10_genuine"]).iterrows():
        genuine = session.t[session.t.delay == 0]
        for start in range(0, len(genuine) - 39, 40):
            taps.append(("genuine", genuine.iloc[start:start + 40]))
    for folder in ["real_hop_raed_top_hall", "real_hop_iphone_hotspot", "validation_wifi_2026_11", "validation_hotspot_2026_11"]:
        for path in fd.files("data/test_only/" + folder):
            early_onset_pairs = fd.pairs(pd.read_csv(path, dtype={"session_id": str}), "block_poisoned")
            if len(early_onset_pairs) >= 40:
                taps.append(("hop from first pair", early_onset_pairs.iloc[:40]))
    for kind, tap in taps:
        ppse_ms = tap.p.to_numpy()
        changepoint_z = abs(np.median(ppse_ms[15:30]) - np.median(ppse_ms[:15])) / noise_ms
        answer = extra.assess(params, "unknown", tap[["p", "a"]].to_numpy(), changepoint_z, GATE_LIMIT)
        counts[kind][answer["outcome"]] = counts[kind].get(answer["outcome"], 0) + 1
    print(f"     recorded development taps as an unknown card: {counts}")
    return check("recorded genuine taps mostly NO ANOMALY OBSERVED, hop taps mostly flagged (consistency only, not validation)",
                 counts["genuine"].get("NO ANOMALY OBSERVED", 0) > 0.9 * sum(counts["genuine"].values())
                 and counts["hop from first pair"].get("SUSPICIOUS TIMING", 0) > 0.5 * sum(counts["hop from first pair"].values()))


if __name__ == "__main__":
    results = test_files_unchanged()
    results += [test_limit_matches_derivation()]
    results += test_enrolled_card_untouched()
    results += [test_genuine_gives_no_anomaly(), test_same_session_relay_kept(), test_jitter_gives_suspicious_without_changing_v2(),
                test_constant_delay_from_first_pair_not_claimed()]
    results += test_baseline_jump()
    results += test_too_few_pairs()
    results += test_first_pair_excluded()
    results += [test_jitter_never_changes_v2(), test_recorded_development_taps()]
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)
