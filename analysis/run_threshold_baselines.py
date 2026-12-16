# Threshold baselines (step 2 of the analysis). No machine learning: one number per pair and one threshold.
#   per_session = how far the pair is from ITS OWN session baseline (needs a genuine calibration window in every session)
#   global_raw  = the raw time, no baseline at all (one threshold for every card and distance)
# Leave-one-card-out: the threshold is set on the genuine pairs of 4 cards and tested on the 5th card, which the threshold has never seen.
# BUILD_1 only (the features file was built from build_1). build_2 and card_6 stay unopened until the final evaluation.
# Run:  python analysis/extract_features.py   (once)   then   python analysis/run_threshold_baselines.py

import os
import numpy as np
import pandas as pd

# ---- settings (fixed in docs/evaluation_plan_DRAFT_2026-10-09.md, section 11) ----
FALSE_ALARM_TARGETS = [0.01, 0.001]            # allowed share of genuine pairs that may raise an alarm (per pair = per transaction)
DELAYS_MS = [1, 2, 5, 10, 20, 50, 100]         # the injected delays
# ----------------------------------------------------------------------------------

project_root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
feature_table = pd.read_csv(os.path.join(project_root, "analysis", "outputs", "features_build1.csv"))
assert set(feature_table["build"]) == {"build_1"}, "this script must only see build_1"

scored_pairs = feature_table[feature_table["in_baseline_window"] == 0].copy()   # the pairs that built the session baseline are not scored (they would look too good)

# one score per pair; a larger score means "more like a relay" (an added delay makes both commands slower)
scored_pairs["score_per_session_ms"] = (scored_pairs["dev_ppse_ms"] + scored_pairs["dev_aid_ms"]) / 2     # mean deviation from the session baseline, in ms
scored_pairs["score_global_raw_ms"] = (scored_pairs["ppse_ms"] + scored_pairs["aid_ms"]) / 2              # mean raw time of the two commands, in ms
score_column_by_detector = {"per_session": "score_per_session_ms", "global_raw": "score_global_raw_ms"}

card_ids = sorted(scored_pairs["card_id"].unique())
result_rows = []
for mode in ("steady", "fresh"):
    mode_pairs = scored_pairs[scored_pairs["mode"] == mode]
    for detector, score_column in score_column_by_detector.items():
        for false_alarm_target in FALSE_ALARM_TARGETS:
            for test_card_id in card_ids:
                training_genuine_pairs = mode_pairs[(mode_pairs["card_id"] != test_card_id) & (mode_pairs["label"] == "genuine")]
                threshold_ms = np.quantile(training_genuine_pairs[score_column], 1 - false_alarm_target)   # only genuine pairs of the OTHER cards set the threshold
                test_pairs = mode_pairs[mode_pairs["card_id"] == test_card_id]
                alarm_raised = test_pairs[score_column] > threshold_ms
                for delay_ms in [0] + DELAYS_MS:                                                          # 0 = genuine pairs (false alarms)
                    alarms_at_delay = alarm_raised[test_pairs["delay_ms"] == delay_ms]
                    result_rows.append(dict(mode=mode, detector=detector, fa_target=false_alarm_target, test_card=test_card_id,
                                            delay_ms=delay_ms, n_pairs=len(alarms_at_delay), n_alarms=int(alarms_at_delay.sum()), threshold_ms=round(threshold_ms, 3)))

results = pd.DataFrame(result_rows)
output_path = os.path.join(project_root, "analysis", "outputs", "threshold_baselines_results.csv")
results.to_csv(output_path, index=False)

# ---- print: detection rate per delay (pooled over the 5 held-out cards) and the false-alarm rate that was really reached ----
pd.set_option("display.width", 200)
for (mode, detector, false_alarm_target), detector_results in results.groupby(["mode", "detector", "fa_target"]):
    pooled_counts = detector_results.groupby("delay_ms")[["n_pairs", "n_alarms"]].sum()
    alarm_rate_by_delay = (pooled_counts["n_alarms"] / pooled_counts["n_pairs"]).round(3)
    genuine_results_by_card = detector_results[detector_results["delay_ms"] == 0].assign(false_alarm_rate=lambda table: table["n_alarms"] / table["n_pairs"])
    print(f"\n=== {mode} | {detector} | target false alarms {false_alarm_target:.1%} ===")
    print("detection rate per delay (ms):", {int(delay_ms): float(alarm_rate_by_delay[delay_ms]) for delay_ms in DELAYS_MS})
    print(f"false alarms reached on held-out cards: pooled {alarm_rate_by_delay[0]:.3f}  (per card: min {genuine_results_by_card['false_alarm_rate'].min():.3f}, max {genuine_results_by_card['false_alarm_rate'].max():.3f})")
print("\nSaved", os.path.abspath(output_path))
print("Read the false-alarm line first: a detection rate only counts if the false-alarm rate on the held-out card is close to the target.")
