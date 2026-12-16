# Tests for detector/card_regression_detector.py. Same style as demo/proxima_pay/test_server.py (no pytest needed).
#   python detector/test_card_regression_detector.py
#
# What these tests check:
#   1. the parameter file is the frozen one (hash), and a changed file is refused;
#   2. hand-made cases for every branch: in range genuine, in range relay, below range (V1 vs V2),
#      above range, exactly on the range edges, unknown card, card_6 (timing-unprotected), layer 1 firing,
#      bad input;
#   3. the module gives the SAME decision as the frozen research code on every development window
#      (data already looked at many times; nothing is scored for a result here);
#   4. on the two spent validation folders, the module reproduces the decisions SAVED by the one-shot
#      scorers on 2026-10-28. This only reads the data and compares with the saved files. It does not run
#      the frozen scorer, does not touch the lock files and is not a new result.
# What they cannot check: the real hardware, real card timing in the live app, or anything about new data.

import os
import sys
import json
import tempfile
import numpy as np
import pandas as pd

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import card_regression_detector as gapline

frozen_folder = os.path.join(here, "..", "research", "card_regression", "frozen")
params = gapline.load_frozen_params()


def check(label, condition):
    print(("PASS " if condition else "FAIL ") + label)
    return bool(condition)


def load_frozen_code():
    # the same way the hashed heldout_eval.py loads them: the code above the __main__ line, nothing run
    frozen_v1_names = {"__file__": os.path.join(frozen_folder, "frozen_detector.py")}   # the frozen code finds its folder from this
    v1_source = open(os.path.join(frozen_folder, "frozen_detector.py")).read().split('if __name__ == "__main__":')[0]
    saved_argv = list(sys.argv)
    sys.argv = ["x"]
    exec(v1_source, frozen_v1_names)
    v2_source = open(os.path.join(frozen_folder, "frozen_detector_v2.py")).read()
    frozen_v2_names = dict(frozen_v1_names)
    exec(v2_source[v2_source.index("def decide(P, c, base, w):"):v2_source.rindex('if __name__ == "__main__":')], frozen_v2_names)
    sys.argv = saved_argv
    return frozen_v1_names, frozen_v2_names


frozen_v1, frozen_v2 = load_frozen_code()


def pairs_on_line(card_id, gap_ms, how_many, shift_ms=0.0, noise_ms=0.05, seed=0):
    # pairs that sit exactly where the card's per-card regression-residual says, plus a small spread; shift_ms adds the same
    # time to PPSE and AID (what a relay with equal delay does)
    card = params["cards"][card_id]
    random_numbers = np.random.default_rng(seed)
    ppse_ms = card["slope"] * gap_ms + card["icept"] + shift_ms + random_numbers.normal(0, noise_ms, how_many)
    aid_ms = ppse_ms + gap_ms + random_numbers.normal(0, noise_ms, how_many)
    return np.column_stack([ppse_ms, aid_ms])


def frozen_answer(version, card_id, baseline, window):
    # ask the frozen code the same question (it wants pandas tables with columns p, a, gap)
    to_table = lambda pairs: pd.DataFrame({"p": pairs[:, 0], "a": pairs[:, 1], "gap": pairs[:, 1] - pairs[:, 0]})
    frozen_decide = frozen_v2["decide"] if version == "V2" else frozen_v1["decide"]
    return frozen_decide(params, card_id, to_table(baseline), to_table(window))[0]


def test_hash_is_checked():
    tampered = json.load(open(gapline.FROZEN_PARAMS_PATH))
    tampered["cards"]["card_1"]["T_gap"] = 99.0
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(tampered, handle)
    try:
        gapline.load_frozen_params(handle.name)
        refused = False
    except ValueError:
        refused = True
    os.remove(handle.name)
    return check("a changed frozen_params.json is refused", refused)


def test_branches():
    results = []
    card = params["cards"]["card_2"]
    middle_gap = (card["gap_lo"] + card["gap_hi"]) / 2
    cases = [
        # (label, card, baseline pairs, window pairs, expected V1, expected V2)
        ("genuine, gap in range", "card_2", pairs_on_line("card_2", middle_gap, 30), pairs_on_line("card_2", middle_gap, 10, seed=1), "GENUINE", "GENUINE"),
        ("late-onset relay (+10 ms, layer 1)", "card_2", pairs_on_line("card_2", middle_gap, 30), pairs_on_line("card_2", middle_gap, 10, shift_ms=10, seed=1), "RELAY", "RELAY"),
        ("relay from the first pair, gap in range, above the line", "card_2", pairs_on_line("card_2", middle_gap, 30, shift_ms=10), pairs_on_line("card_2", middle_gap, 10, shift_ms=10, seed=1), "RELAY", "RELAY"),
        ("relay from the first pair, gap BELOW range (the V2 rule)", "card_2", pairs_on_line("card_2", card["gap_lo"] - 3, 30), pairs_on_line("card_2", card["gap_lo"] - 3, 10, seed=1), "UNCERTAIN", "RELAY"),
        ("gap ABOVE range (both abstain)", "card_2", pairs_on_line("card_2", card["gap_hi"] + 3, 30), pairs_on_line("card_2", card["gap_hi"] + 3, 10, seed=1), "UNCERTAIN", "UNCERTAIN"),
        ("unknown card, no relay", "card_99", pairs_on_line("card_2", middle_gap, 30), pairs_on_line("card_2", middle_gap, 10, seed=1), "UNCERTAIN", "UNCERTAIN"),
        ("unknown card, gap far below every range (V2 still abstains: no line)", "card_99", pairs_on_line("card_2", 1.0, 30), pairs_on_line("card_2", 1.0, 10, seed=1), "UNCERTAIN", "UNCERTAIN"),
        ("unknown card, late-onset relay (layer 1, new-card threshold)", "card_99", pairs_on_line("card_2", middle_gap, 30), pairs_on_line("card_2", middle_gap, 10, shift_ms=10, seed=1), "RELAY", "RELAY"),
        ("card_6 (timing-unprotected), gap below its range", "card_6", pairs_on_line("card_6", params["cards"]["card_6"]["gap_lo"] - 3, 30), pairs_on_line("card_6", params["cards"]["card_6"]["gap_lo"] - 3, 10, seed=1), "UNCERTAIN", "UNCERTAIN"),
        ("card_6, late-onset relay (layer 1 still works)", "card_6", pairs_on_line("card_6", 40, 30), pairs_on_line("card_6", 40, 10, shift_ms=15, seed=1), "RELAY", "RELAY"),
    ]
    for label, card_id, baseline, window, expected_v1, expected_v2 in cases:
        got_v1 = gapline.decide(params, card_id, baseline, window, "V1")["decision"]
        got_v2 = gapline.decide(params, card_id, baseline, window, "V2")["decision"]
        same_as_frozen = got_v1 == frozen_answer("V1", card_id, baseline, window) and got_v2 == frozen_answer("V2", card_id, baseline, window)
        results.append(check(f"{label}: V1 {got_v1} (want {expected_v1}), V2 {got_v2} (want {expected_v2}), same as frozen code",
                             got_v1 == expected_v1 and got_v2 == expected_v2 and same_as_frozen))
    return results


def test_range_edges():
    # the frozen range check is inclusive: gap exactly on gap_lo or gap_hi counts as inside the range
    # A window gap can not always be built to equal the stored edge exactly in floating point, so this test
    # works the other way round: build a window, then set the edge in a TEST COPY of the parameters to that
    # window's exact median gap. The real frozen_params.json is not changed.
    results = []
    for edge_name in ["gap_lo", "gap_hi"]:
        test_params = json.loads(json.dumps(params))
        card = test_params["cards"]["card_2"]
        middle_gap = (card["gap_lo"] + card["gap_hi"]) / 2
        baseline = pairs_on_line("card_2", middle_gap, 30)
        window = pairs_on_line("card_2", middle_gap, 10, seed=1)
        card[edge_name] = float(np.median(window[:, 1] - window[:, 0]))
        answer = gapline.decide(test_params, "card_2", baseline, window, "V2")
        to_table = lambda pairs: pd.DataFrame({"p": pairs[:, 0], "a": pairs[:, 1], "gap": pairs[:, 1] - pairs[:, 0]})
        frozen_decision = frozen_v2["decide"](test_params, "card_2", to_table(baseline), to_table(window))[0]
        results.append(check(f"gap exactly on {edge_name} counts as inside the range (V2 {answer['decision']}, frozen {frozen_decision}, reason: {answer['gap_reason']})",
                             answer["gap_reason"] == "gap inside the card's enrolled range" and answer["decision"] == frozen_decision))
    return results


def test_bad_input_is_refused():
    good_baseline = pairs_on_line("card_1", 12, 30)
    good_window = pairs_on_line("card_1", 12, 10)
    bad_cases = [
        ("29 baseline pairs", good_baseline[:29], good_window, "V2"),
        ("9 window pairs", good_baseline, good_window[:9], "V2"),
        ("a missing time (NaN)", good_baseline, np.where(np.arange(20).reshape(10, 2) == 3, np.nan, good_window), "V2"),
        ("a zero time", np.vstack([good_baseline[:29], [0.0, 10.0]]), good_window, "V2"),
        ("an unknown version", good_baseline, good_window, "V3"),
    ]
    results = []
    for label, baseline, window, version in bad_cases:
        try:
            gapline.decide(params, "card_1", baseline, window, version)
            refused = False
        except ValueError:
            refused = True
        results.append(check(f"refuses {label}", refused))
    return results


def windows_of_folder(folder):
    # every (card, condition, baseline, window) the frozen score_folder() builds, in the same order
    for file_path in frozen_v1["files"](folder):
        session = pd.read_csv(file_path, dtype={"session_id": str})
        card_id = session.card_id.iloc[0]
        steady = frozen_v1["pairs"](session, "steady")
        genuine = steady[steady.delay == 0]
        conditions = [("genuine", genuine.iloc[:30], genuine.iloc[30:])]
        if (steady.delay < 0).any():
            conditions.append(("real hop", genuine.iloc[:30], steady[steady.delay < 0]))
        for delay in sorted(steady.delay[steady.delay > 0].unique()):
            conditions.append((f"injected {delay:g} ms", genuine.iloc[:30], steady[steady.delay == delay]))
        for mode in ["block_clean", "block_poisoned"]:
            block = frozen_v1["pairs"](session, mode)
            if len(block) > 30:
                conditions.append((mode if mode == "block_poisoned" else "block_clean relayed", block.iloc[:30], block.iloc[30:]))
        for condition, baseline, test_part in conditions:
            if len(baseline) < 30:
                continue
            for window in frozen_v1["windows"](test_part):
                yield os.path.basename(file_path), card_id, condition, baseline, window


def test_same_as_frozen_on_development_data():
    results = []
    for folder in ["data/test_only/real_hop_raed_top_hall", "data/test_only/real_hop_iphone_hotspot"]:
        total = 0
        different = 0
        decision_counts = {}
        for _, card_id, _, baseline, window in windows_of_folder(folder):
            for version in ["V1", "V2"]:
                ours = gapline.decide(params, card_id, baseline[["p", "a"]].to_numpy(), window[["p", "a"]].to_numpy(), version)["decision"]
                theirs = frozen_answer(version, card_id, baseline[["p", "a"]].to_numpy(), window[["p", "a"]].to_numpy())
                total += 1
                different += ours != theirs
                decision_counts[ours] = decision_counts.get(ours, 0) + 1
        results.append(check(f"{folder}: module = frozen code on {total - different} of {total} (window, version) decisions {decision_counts}",
                             total > 0 and different == 0))
    return results


def test_reproduces_saved_validation_decisions():
    # read-only comparison with the saved one-shot outputs; nothing is written, no lock is touched
    results = []
    for folder_name in ["validation_wifi_2026_11", "validation_hotspot_2026_11"]:
        for version, prefix in [("V1", "validation_windows_"), ("V2", "validation_v2_windows_")]:
            saved = pd.read_csv(os.path.join(frozen_folder, prefix + folder_name + ".csv"))
            ours = [gapline.decide(params, card_id, baseline[["p", "a"]].to_numpy(), window[["p", "a"]].to_numpy(), version)["decision"]
                    for _, card_id, _, baseline, window in windows_of_folder("data/test_only/" + folder_name)]
            matches = len(ours) == len(saved) and all(np.array(ours) == saved.decision.to_numpy())
            results.append(check(f"{folder_name} {version}: module reproduces {sum(np.array(ours) == saved.decision.to_numpy()) if len(ours) == len(saved) else 'n/a'} of {len(saved)} saved decisions",
                                 matches))
    return results


if __name__ == "__main__":
    results = [test_hash_is_checked()]
    results += test_branches()
    results += test_range_edges()
    results += test_bad_input_is_refused()
    results += test_same_as_frozen_on_development_data()
    results += test_reproduces_saved_validation_decisions()
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)
