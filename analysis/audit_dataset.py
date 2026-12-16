# Audit of the dataset sessions: checks every session file and the coverage of the whole dataset.
# Run after each collection day and again before any analysis:   python analysis/audit_dataset.py
# Optional: python analysis/audit_dataset.py <folder with session CSV files>
# It never changes the data files. It writes audit_report.csv next to them.

import glob
import os
import sys
import numpy as np
import pandas as pd

session_folder = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "dataset")
# (build, placement) -> distance -> sessions per card (PLAN.md D22). build_1 = days 1 to 3 (1 session per card, distance and placement per day);
# build_2 = day 4 only (rebuilt jig, 1 per card, distance and placement). Placement: corner (card pushed into the corner of the stops) or center (marked outline).
TARGET_SESSIONS_PER_CARD = {("build_1", "corner"): {11: 3, 5: 3, 23: 3}, ("build_1", "center"): {11: 3, 5: 3, 23: 3},
                            ("build_2", "corner"): {11: 1, 5: 1, 23: 1}, ("build_2", "center"): {11: 1, 5: 1, 23: 1}}
BUILDS = sorted(set(build for build, _ in TARGET_SESSIONS_PER_CARD))
PLACEMENTS = sorted(set(placement for _, placement in TARGET_SESSIONS_PER_CARD))
CARDS = ["card_1", "card_2", "card_3", "card_4", "card_5"]
REQUIRED_COLUMNS = ["session_id", "card_id", "distance_mm", "build", "placement", "lib_version", "mode", "pair_index", "warmup",
                    "command", "delay_ms", "label", "rtt_card_us", "rtt_total_us", "hop_us", "sw", "ok", "after_recovery",
                    "run_status", "overhead_us"]

# Reference: the card-side PPSE time of each card at each distance in the genuine-timing reference runs (patched2, jig). A session far outside
# its range probably has a wrong card or distance label (the typing mistake that the driver cannot detect).
project_root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
genuine_timing_paths = glob.glob(os.path.join(project_root, "data", "**", "genuine_timing_patched2_*.csv"), recursive=True)
reference_ppse_ms = {}          # (card_id, distance_mm) -> median card-side PPSE time of each reference run, later reduced to (lowest, highest)
for genuine_timing_path in set(genuine_timing_paths):
    if "experiments" in genuine_timing_path or "dataset" in genuine_timing_path:               # checks of the hardware are not reference data
        continue
    run = pd.read_csv(genuine_timing_path)
    if not {"card_id", "distance_mm", "position", "round", "command", "rtt_us", "ok"}.issubset(run.columns):
        continue
    if not str(run["position"].iloc[0]).startswith("jig"):
        continue
    ppse_rows = run[(run["round"] >= 5) & (run["command"] == "PPSE") & (run["ok"] == 1)]
    if len(ppse_rows) > 20:
        card_and_distance = (run["card_id"].iloc[0], int(run["distance_mm"].iloc[0]))
        reference_ppse_ms.setdefault(card_and_distance, []).append(float(ppse_rows["rtt_us"].median()) / 1000.0)
reference_ppse_ms = {card_and_distance: (min(run_medians_ms), max(run_medians_ms)) for card_and_distance, run_medians_ms in reference_ppse_ms.items()}

session_paths = sorted(glob.glob(os.path.join(session_folder, "session_*.csv")))
print(f"Found {len(session_paths)} session files in {os.path.abspath(session_folder)}\n")

session_results = []
for session_path in session_paths:
    session_file_name = os.path.basename(session_path)
    session = pd.read_csv(session_path)
    problem_flags = []
    missing_columns = [column for column in REQUIRED_COLUMNS if column not in session.columns]
    if missing_columns:
        session_results.append(dict(file=session_file_name, flags="OLD FORMAT (missing " + ", ".join(missing_columns[:4]) + "...)", card="?", distance=0, build="?", placement="?", day="?",
                                    status="?", rows=len(session), fresh_pairs=0, steady_pairs=0, failed_pct=0.0, slope=np.nan, hop_err_ms=np.nan,
                                    ovh_median=np.nan, ovh_std=np.nan, genuine_pct=np.nan))
        continue

    card_id, distance_mm, build = session["card_id"].iloc[0], int(session["distance_mm"].iloc[0]), session["build"].iloc[0]
    placement = session["placement"].iloc[0]
    if placement not in PLACEMENTS:
        problem_flags.append(f"placement {placement} is not one of {PLACEMENTS}")
    day = str(session["session_id"].iloc[0])[:8]
    run_status = session["run_status"].iloc[0]
    successful_exchanges = session[session["ok"] == 1]
    usable_exchanges = session[(session["ok"] == 1) & (session["warmup"] == 0) & (session["after_recovery"] == 0)]
    steady_exchanges = usable_exchanges[usable_exchanges["mode"] == "steady"]
    fresh_exchanges = usable_exchanges[usable_exchanges["mode"] == "fresh"]

    if (session["lib_version"] != "patched2").any():
        problem_flags.append("library is not patched2")
    if not ((session["label"] == "genuine") == (session["delay_ms"] == 0)).all():
        problem_flags.append("label does not match delay_ms")
    if run_status != "complete":
        problem_flags.append(run_status)
    failed_percent = 100.0 * (session["ok"] == 0).mean()
    if failed_percent > 0:
        problem_flags.append(f"{failed_percent:.1f} % failed commands (kept)")
    if (successful_exchanges["sw"].astype(str) != "9000").any():
        problem_flags.append("status word other than 9000 on an ok row")

    # the injected delay must be what was asked for (hop_us is the measured wait) and must show up in the total time
    hop_error_ms = float((successful_exchanges["hop_us"] / 1000.0 - successful_exchanges["delay_ms"]).abs().median()) if len(successful_exchanges) else np.nan
    if hop_error_ms > 0.2:
        problem_flags.append(f"measured delay differs from the requested one by {hop_error_ms:.2f} ms")
    steady_ppse = steady_exchanges[steady_exchanges["command"] == "PPSE"]
    mean_total_ms_by_delay = steady_ppse.groupby("delay_ms")["rtt_total_us"].mean() / 1000.0
    delay_slope = float(np.polyfit(mean_total_ms_by_delay.index.values, mean_total_ms_by_delay.values, 1)[0]) if len(mean_total_ms_by_delay) >= 3 else np.nan
    if not np.isnan(delay_slope) and not (0.95 <= delay_slope <= 1.05):
        problem_flags.append(f"delay slope {delay_slope:.3f} (should be about 1)")

    # the laptop path outside the card must be steady
    overhead_ms = steady_exchanges["overhead_us"] / 1000.0
    overhead_median_ms, overhead_std_ms = (float(overhead_ms.median()), float(overhead_ms.std())) if len(overhead_ms) > 5 else (np.nan, np.nan)
    if not np.isnan(overhead_median_ms) and not (2.0 <= overhead_median_ms <= 6.0):
        problem_flags.append(f"overhead median {overhead_median_ms:.2f} ms outside 2 to 6")
    if not np.isnan(overhead_std_ms) and overhead_std_ms > 0.5:
        problem_flags.append(f"overhead std {overhead_std_ms:.2f} ms above 0.5")

    card_side_ppse_ms = steady_exchanges[(steady_exchanges["command"] == "PPSE") & (steady_exchanges["delay_ms"] == 0)]["rtt_card_us"].median() / 1000.0
    if (card_id, distance_mm) in reference_ppse_ms and not np.isnan(card_side_ppse_ms):
        lowest_ms, highest_ms = reference_ppse_ms[(card_id, distance_mm)]
        if not (lowest_ms - 3.0 <= card_side_ppse_ms <= highest_ms + 3.0):
            problem_flags.append(f"card-side PPSE median {card_side_ppse_ms:.1f} ms is outside the reference range {lowest_ms:.1f} to {highest_ms:.1f} ms "
                                 f"for {card_id} at {distance_mm} mm: check the card and distance labels")

    genuine_percent = 100.0 * (steady_exchanges["label"] == "genuine").mean() if len(steady_exchanges) else np.nan
    if not np.isnan(genuine_percent) and not (30.0 <= genuine_percent <= 60.0):
        problem_flags.append(f"genuine share {genuine_percent:.0f} % outside 30 to 60")
    if len(fresh_exchanges[fresh_exchanges["command"] == "PPSE"]) < 20:
        problem_flags.append("fewer than 20 fresh PPSE exchanges")

    session_results.append(dict(file=session_file_name, flags="; ".join(problem_flags) if problem_flags else "OK", card=card_id, distance=distance_mm, build=build, placement=placement, day=day,
                                status=run_status, rows=len(session), fresh_pairs=len(fresh_exchanges[fresh_exchanges["command"] == "PPSE"]),
                                steady_pairs=len(steady_exchanges[steady_exchanges["command"] == "PPSE"]), failed_pct=round(failed_percent, 2),
                                slope=round(delay_slope, 3) if not np.isnan(delay_slope) else np.nan, hop_err_ms=round(hop_error_ms, 3),
                                ovh_median=round(overhead_median_ms, 2) if not np.isnan(overhead_median_ms) else np.nan,
                                ovh_std=round(overhead_std_ms, 2) if not np.isnan(overhead_std_ms) else np.nan,
                                genuine_pct=round(genuine_percent, 0) if not np.isnan(genuine_percent) else np.nan))

if not session_results:
    print("No session files yet. Run the session collector first (python collection/collect_session.py).")
    sys.exit(0)

report = pd.DataFrame(session_results)
pd.set_option("display.width", 250)
pd.set_option("display.max_columns", 30)
pd.set_option("display.max_colwidth", 70)

print("=== Per session ===")
print(report[["file", "card", "distance", "build", "placement", "day", "status", "rows", "failed_pct", "slope", "ovh_median", "ovh_std", "genuine_pct", "flags"]]
      .assign(file=report["file"].str.slice(-28)).to_string(index=False))

possible_duplicates = report[report.duplicated(subset=["card", "distance", "day", "ovh_median", "rows"], keep=False) & (report["card"] != "?")]
if len(possible_duplicates):
    print("\nPossible duplicate sessions (same card, distance, day, rows and overhead):")
    print(possible_duplicates[["file"]].to_string(index=False))

readable_sessions = report[(report["card"] != "?")]
coverage_problems = []
for (build, placement), target_sessions_by_distance in TARGET_SESSIONS_PER_CARD.items():
    print(f"\n=== Coverage, build {build}, placement {placement}: sessions per card and distance (target {target_sessions_by_distance[11]} / {target_sessions_by_distance[5]} / {target_sessions_by_distance[23]} at 11 / 5 / 23 mm) ===")
    sessions_in_group = readable_sessions[(readable_sessions["build"] == build) & (readable_sessions["placement"] == placement)]
    if len(sessions_in_group):
        coverage = sessions_in_group.pivot_table(index="card", columns="distance", values="file", aggfunc="count", fill_value=0).reindex(CARDS, fill_value=0)
    else:
        coverage = pd.DataFrame(0, index=CARDS, columns=[11, 5, 23])
    for distance_mm in (5, 11, 23):
        if distance_mm not in coverage.columns:
            coverage[distance_mm] = 0
    coverage = coverage.fillna(0).astype(int)
    print(coverage[[11, 5, 23]].to_string())
    for card_id in CARDS:
        for distance_mm, target_sessions in target_sessions_by_distance.items():
            sessions_found = int(coverage.loc[card_id, distance_mm])
            if sessions_found < target_sessions:
                coverage_problems.append(f"{build}/{placement}: {card_id} at {distance_mm} mm has {sessions_found} of {target_sessions} sessions")
unknown_builds = sorted(set(readable_sessions["build"]) - set(BUILDS))
if unknown_builds:
    coverage_problems.append(f"unknown build label(s) {unknown_builds}: only build_1 (days 1 to 3) and build_2 (day 4, after the rebuild) are allowed")

print("\n=== Coverage: sessions per card and day ===")
print(readable_sessions.pivot_table(index="card", columns="day", values="file", aggfunc="count", fill_value=0).reindex(CARDS, fill_value=0).to_string())
print("\nBuilds used:", sorted(readable_sessions["build"].unique().tolist()), "| placements used:", sorted(readable_sessions["placement"].unique().tolist()), "| days:", sorted(readable_sessions["day"].unique().tolist()))

flagged_sessions = report[report["flags"] != "OK"]
print("\n=== Verdict ===")
print(f"Sessions flagged: {len(flagged_sessions)} of {len(report)}")
if len(readable_sessions["day"].unique()) < 2 or len(set(readable_sessions["build"]) & set(BUILDS)) < 2:
    coverage_problems.append("fewer than 2 days or fewer than 2 builds (build_1 and build_2)")
if coverage_problems:
    print("Not complete yet:")
    for problem in coverage_problems:
        print("  -", problem)
if len(flagged_sessions) == 0 and not coverage_problems:
    print("All sessions pass and the coverage is complete: READY for analysis.")
else:
    print("Look at the flagged sessions (a flag is a reason to look, not to delete: failures and partial sessions are kept).")

report_path = os.path.join(session_folder, "audit_report.csv")
report.to_csv(report_path, index=False)
print("\nSaved", os.path.abspath(report_path))
