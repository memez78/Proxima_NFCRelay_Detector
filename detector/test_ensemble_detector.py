# Tests for detector/ensemble_detector.py (the OR-ensemble: pair-level RF model, window-level RF model, standard-deviation rule).
# Run:   python detector/test_ensemble_detector.py
import os, sys, json, shutil, tempfile
import numpy as np
import pandas as pd

here = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.dirname(here)
sys.path.insert(0, here)
import ensemble_detector

results = []


def check(name, passed):
    print(("PASS " if passed else "FAIL ") + name)
    results.append(bool(passed))


ensemble = ensemble_detector.load()
check("the saved models load and match the hashes in models/ensemble_config.json", set(ensemble) == {"config", "pair_rf_model", "window_rf_model"})

# a tampered config must stop the loader
folder = tempfile.mkdtemp()
for name in ("pair_rf_model.joblib", "window_rf_model.joblib", "ensemble_config.json"):
    shutil.copy(os.path.join(project_root, "models", name), folder)
config = json.load(open(os.path.join(folder, "ensemble_config.json")))
config["files_sha256"]["pair_rf_model.joblib"] = "0" * 64
json.dump(config, open(os.path.join(folder, "ensemble_config.json"), "w"))
try:
    ensemble_detector.load(folder)
    check("a model file that does not match its hash is refused", False)
except ValueError:
    check("a model file that does not match its hash is refused", True)
shutil.rmtree(folder)

# made-up taps with the noise of a real card: a calm window does not fire, a window 20 ms slower does
random = np.random.default_rng(0)
baseline = [(50 + random.normal(0, 0.3), 53 + random.normal(0, 0.3)) for _ in range(30)]
calm = [(50 + random.normal(0, 0.3), 53 + random.normal(0, 0.3)) for _ in range(10)]
slow = [(p + 20, a + 20) for p, a in calm]
calm_result, slow_result = ensemble_detector.score(ensemble, baseline, calm), ensemble_detector.score(ensemble, baseline, slow)
check(f"a calm window fires no layer ({calm_result['fired']})", calm_result["any_fired"] is False)
check(f"a late-onset window 20 ms slower fires the RF models ({slow_result['fired']})", slow_result["fired"]["pair_rf_model"] and slow_result["fired"]["window_rf_model"])
jittery = [(p + random.normal(0, 6), a) for p, a in calm]
jitter_result = ensemble_detector.score(ensemble, baseline, jittery)
check(f"a window whose PPSE times spread by about 6 ms fires the standard-deviation rule ({jitter_result['sd_rule_ms']} ms > {jitter_result['limits']['sd_rule_ms']:.2f})", jitter_result["fired"]["sd_rule"])

# wrong number of pairs
try:
    ensemble_detector.score(ensemble, baseline[:29], calm)
    check("29 baseline pairs are refused", False)
except ValueError:
    check("29 baseline pairs are refused", True)

# the same feature code as the notebook: the saved window features come in the order of the config
features = ensemble_detector.window_features(pd.DataFrame(baseline, columns=["ppse_ms", "aid_ms"]), pd.DataFrame(calm, columns=["ppse_ms", "aid_ms"]))
check("the 15 window features are the ones named in the config", sorted(features.index) == sorted(ensemble["config"]["window_features"]))

# real recorded genuine windows (development data; the saved models were fitted on them, so this checks that the code runs on real pairs, it is not a validation)
session_files = sorted(f for f in os.listdir(os.path.join(project_root, "data", "dataset")) if f.startswith("session_") and f.endswith(".csv"))[:3]
fired_any, windows_checked = 0, 0
for session_file in session_files:
    rows = pd.read_csv(os.path.join(project_root, "data", "dataset", session_file), dtype={"session_id": str})
    kept = rows[(rows.ok == 1) & (rows.warmup == 0) & (rows.after_recovery == 0) & (rows["mode"] == "steady") & (rows.delay_ms == 0)].drop_duplicates(["pair_index", "command"])
    ppse, aid = kept[kept.command == "PPSE"].set_index("pair_index").rtt_total_us / 1000, kept[kept.command == "AID"].set_index("pair_index").rtt_total_us / 1000
    pairs = list(pd.DataFrame({"p": ppse, "a": aid}).dropna().sort_index().itertuples(index=False, name=None))
    for start in range(30, len(pairs) - 10, 10):
        windows_checked += 1
        fired_any += ensemble_detector.score(ensemble, pairs[:30], pairs[start:start + 10])["any_fired"]
check(f"the ensemble runs on {windows_checked} real genuine windows of 3 recorded sessions ({fired_any} fired)", windows_checked > 0)

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
