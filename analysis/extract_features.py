# Feature extraction (step 1 of the analysis). Reads the BUILD_1 session files only and writes one table: one row per PAIR
# (one SELECT PPSE + one SELECT AID = one transaction start). It trains no model.
# build_2 and the test-only sets (card_6) are never read here: they stay unopened until the final evaluation (evaluation plan, section 11).
# Run from anywhere:  python analysis/extract_features.py

import glob
import os
import numpy as np
import pandas as pd

# ---- settings (fixed in docs/evaluation_plan_DRAFT_2026-10-09.md, section 11) ----
BASELINE_PAIRS_STEADY = 30     # genuine pairs used for the baseline in steady mode
BASELINE_PAIRS_FRESH = 10      # genuine pairs used for the baseline in fresh mode (a session has only about 23 genuine fresh pairs)
MAD_FLOOR_MS = 0.1             # smallest spread allowed when dividing by the MAD (measurement step is about 0.12 ms)
# ----------------------------------------------------------------------------------

project_root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
session_paths = sorted(glob.glob(os.path.join(project_root, "data", "dataset", "session_*_build_1_*.csv")))
session_paths = [session_path for session_path in session_paths if "_partial" not in session_path]   # partial runs stay out of the models (they are counted as failures elsewhere)
assert all("_build_1_" in os.path.basename(session_path) for session_path in session_paths), "only build_1 files may be read here"
print(f"Reading {len(session_paths)} complete build_1 session files (build_2 and test-only data are not read).\n")

pair_tables = []
skipped_sessions = []
for session_path in session_paths:
    session = pd.read_csv(session_path)

    # keep only exchanges that are good timing samples: command worked, not a warm-up pair, not the first exchange after a restart
    usable_exchanges = session[(session["ok"] == 1) & (session["warmup"] == 0) & (session["after_recovery"] == 0)]
    ppse_exchanges = usable_exchanges[usable_exchanges["command"] == "PPSE"].set_index("pair_index")
    aid_exchanges = usable_exchanges[usable_exchanges["command"] == "AID"].set_index("pair_index")

    # a pair needs BOTH commands to be good (inner join on the pair number)
    session_pairs = ppse_exchanges[["session_id", "card_id", "distance_mm", "build", "placement", "mode", "delay_ms", "label"]].copy()
    session_pairs["ppse_ms"] = ppse_exchanges["rtt_total_us"] / 1000.0          # laptop-side time, microseconds -> milliseconds
    session_pairs = session_pairs.join((aid_exchanges["rtt_total_us"] / 1000.0).rename("aid_ms"), how="inner")
    session_pairs["gap_ms"] = session_pairs["aid_ms"] - session_pairs["ppse_ms"]    # AID minus PPSE inside the same pair
    session_pairs = session_pairs.reset_index().sort_values("pair_index")            # time order inside the session

    for mode, baseline_pair_count in (("steady", BASELINE_PAIRS_STEADY), ("fresh", BASELINE_PAIRS_FRESH)):
        mode_pairs = session_pairs[session_pairs["mode"] == mode].copy()
        genuine_pairs = mode_pairs[mode_pairs["label"] == "genuine"]
        if len(genuine_pairs) < baseline_pair_count:
            skipped_sessions.append((os.path.basename(session_path)[-30:], mode, len(genuine_pairs)))
            continue
        baseline_pairs = genuine_pairs.head(baseline_pair_count)      # the first genuine pairs in time order = the calibration window
        for measure in ("ppse_ms", "aid_ms", "gap_ms"):
            baseline_ms = baseline_pairs[measure].median()
            spread_ms = max(1.4826 * (baseline_pairs[measure] - baseline_ms).abs().median(), MAD_FLOOR_MS)   # 1.4826 makes the MAD comparable to a standard deviation
            mode_pairs["base_" + measure] = baseline_ms
            mode_pairs["dev_" + measure] = mode_pairs[measure] - baseline_ms                 # deviation from the session baseline (ms)
            mode_pairs["z_" + measure] = mode_pairs["dev_" + measure] / spread_ms            # the same deviation in robust units
        mode_pairs["in_baseline_window"] = mode_pairs["pair_index"].isin(baseline_pairs["pair_index"]).astype(int)   # these pairs built the baseline: leave them out when scoring
        pair_tables.append(mode_pairs)

feature_table = pd.concat(pair_tables, ignore_index=True)
output_folder = os.path.join(project_root, "analysis", "outputs")
os.makedirs(output_folder, exist_ok=True)
output_path = os.path.join(output_folder, "features_build1.csv")
feature_table.to_csv(output_path, index=False)

# ---- summary ----
print(f"Pairs kept: {len(feature_table)} ({feature_table['session_id'].nunique()} sessions)")
print(feature_table.groupby(["mode", "label"]).size().unstack().to_string(), "\n")
if skipped_sessions:
    print("Mode/session combinations skipped (fewer genuine pairs than K):")
    for skipped in skipped_sessions:
        print("  ", skipped)
    print()

# sanity check against the earlier K analysis: how far is the median of the first K genuine pairs from the median of ALL genuine pairs of the session?
baseline_errors = []
for (session_id, mode), session_mode_pairs in feature_table.groupby(["session_id", "mode"]):
    all_genuine_pairs = session_mode_pairs[session_mode_pairs["label"] == "genuine"]
    baseline_errors.append((mode, abs(all_genuine_pairs["base_ppse_ms"].iloc[0] - all_genuine_pairs["ppse_ms"].median()),
                            abs(all_genuine_pairs["base_aid_ms"].iloc[0] - all_genuine_pairs["aid_ms"].median())))
baseline_errors = pd.DataFrame(baseline_errors, columns=["mode", "ppse_err_ms", "aid_err_ms"])
print("Baseline error = |median of first K genuine pairs - median of all genuine pairs of the session| (ms):")
print(baseline_errors.groupby("mode").agg(median_ppse=("ppse_err_ms", "median"), p90_ppse=("ppse_err_ms", lambda errors: errors.quantile(0.9)),
                                          median_aid=("aid_err_ms", "median"), p90_aid=("aid_err_ms", lambda errors: errors.quantile(0.9))).round(3).to_string(), "\n")

# the columns a detector may use as INPUT, and the ones that are only labels or groups (never inputs)
INPUT_COLUMNS = ["ppse_ms", "aid_ms", "gap_ms", "dev_ppse_ms", "dev_aid_ms", "dev_gap_ms", "z_ppse_ms", "z_aid_ms", "z_gap_ms", "mode"]
ONLY_LABEL_OR_GROUP = ["delay_ms", "label", "session_id", "card_id", "distance_mm", "build", "placement", "pair_index", "in_baseline_window"]
print("Possible detector inputs:", INPUT_COLUMNS)
print("Labels and groups only (never inputs):", ONLY_LABEL_OR_GROUP)
print("\nSaved", os.path.abspath(output_path))
