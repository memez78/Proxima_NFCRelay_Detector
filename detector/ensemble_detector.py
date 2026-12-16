# The OR-ensemble of the hybrid detector: pair-level RF model, window-level RF model and the standard-deviation rule (thesis Section 3.7, notebook Steps 3 to 10).
# It loads the saved models from models/ and checks their sha256 against models/ensemble_config.json first.
# A tap is RELAY from this detector if the pair-level RF model, the window-level RF model or the standard-deviation rule fires.
import os
import json
import hashlib
import joblib
import numpy as np
import pandas as pd

project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL_FOLDER = os.path.join(project_root, "models")


def robust_noise(values):
    # 1.4826 x MAD with a 0.1 ms floor, the same noise measure as the notebook and the per-card regression-residual check
    return max(1.4826 * np.median(np.abs(values - np.median(values))), 0.1)


def pair_features(baseline, window):
    # each pair of the window against the baseline of the same tap (the six features of Section 3.5)
    # baseline and window are tables with the columns ppse_ms and aid_ms
    baseline_gap_ms = baseline.aid_ms - baseline.ppse_ms
    window_gap_ms = window.aid_ms - window.ppse_ms

    dev_ppse_ms = window.ppse_ms - baseline.ppse_ms.median()
    dev_aid_ms = window.aid_ms - baseline.aid_ms.median()
    dev_gap_ms = window_gap_ms - baseline_gap_ms.median()

    features = pd.DataFrame({"dev_ppse_ms": dev_ppse_ms, "dev_aid_ms": dev_aid_ms, "dev_gap_ms": dev_gap_ms})
    features["z_ppse_ms"] = dev_ppse_ms / robust_noise(baseline.ppse_ms)
    features["z_aid_ms"] = dev_aid_ms / robust_noise(baseline.aid_ms)
    features["z_gap_ms"] = dev_gap_ms / robust_noise(baseline_gap_ms)
    return features


def window_features(baseline, window):
    # the median of the pair features plus how much the 10 pairs spread (the 15 features of the window-level RF model)
    features = pair_features(baseline, window).median()

    baseline_gap_ms = baseline.aid_ms - baseline.ppse_ms
    window_gap_ms = window.aid_ms - window.ppse_ms
    # the feature names keep the short tags p, a and gap, because the saved models and the config use them
    spread_inputs = (("p", window.ppse_ms, baseline.ppse_ms), ("a", window.aid_ms, baseline.aid_ms), ("gap", window_gap_ms, baseline_gap_ms))
    for tag, window_values_ms, baseline_values_ms in spread_inputs:
        window_sd_ms = np.std(window_values_ms, ddof=1)
        features[f"sd_{tag}"] = window_sd_ms
        features[f"sd_ratio_{tag}"] = window_sd_ms / robust_noise(baseline_values_ms)
        features[f"range_{tag}"] = window_values_ms.max() - window_values_ms.min()
    return features


def load(model_folder=MODEL_FOLDER):
    # returns the two models and the config; refuses to load a file whose sha256 differs from the config
    with open(os.path.join(model_folder, "ensemble_config.json"), encoding="utf-8") as config_file:
        config = json.load(config_file)

    models = {}
    for file_name, expected_hash in config["files_sha256"].items():
        model_path = os.path.join(model_folder, file_name)
        with open(model_path, "rb") as model_file:
            real_hash = hashlib.sha256(model_file.read()).hexdigest()
        if real_hash != expected_hash:
            raise ValueError(f"{model_path} does not match the hash in ensemble_config.json - refusing to use it.")
        models[file_name.split(".")[0]] = joblib.load(model_path)

    return {"config": config, "pair_rf_model": models["pair_rf_model"], "window_rf_model": models["window_rf_model"]}


def score(ensemble, baseline_pairs, window_pairs):
    # baseline_pairs: 30 (PPSE ms, AID ms) pairs; window_pairs: the next 10. Returns the three scores, which layers fired and the OR of them.
    config = ensemble["config"]
    if len(baseline_pairs) != config["baseline_pairs"] or len(window_pairs) != config["window_pairs"]:
        raise ValueError(f"need {config['baseline_pairs']} baseline pairs and {config['window_pairs']} window pairs")
    baseline = pd.DataFrame(baseline_pairs, columns=["ppse_ms", "aid_ms"], dtype=float)
    window = pd.DataFrame(window_pairs, columns=["ppse_ms", "aid_ms"], dtype=float)

    # pair-level model: score every pair of the window, then take the mean
    pair_table = pair_features(baseline, window)[config["pair_features"]]
    pair_score = float(ensemble["pair_rf_model"].predict_proba(pair_table)[:, 1].mean())

    # window-level model: one row of 15 features for the whole window
    window_row = window_features(baseline, window)[config["window_features"]].to_frame().T.astype(float)
    window_score = float(ensemble["window_rf_model"].predict_proba(window_row)[:, 1][0])

    # standard-deviation rule: how much the PPSE times of the window spread
    sd_rule_ms = float(np.std(window.ppse_ms, ddof=1))

    limits = config["limits"]
    fired = {"pair_rf_model": pair_score > limits["pair_rf_model"],
             "window_rf_model": window_score > limits["window_rf_model"],
             "sd_rule": sd_rule_ms > limits["sd_rule_ms"]}
    fired_as_bool = {name: bool(value) for name, value in fired.items()}

    return {"pair_rf_model_score": round(pair_score, 4),
            "window_rf_model_score": round(window_score, 4),
            "sd_rule_ms": round(sd_rule_ms, 3),
            "fired": fired_as_bool,
            "any_fired": any(fired_as_bool.values()),
            "limits": {"pair_rf_model": limits["pair_rf_model"], "window_rf_model": limits["window_rf_model"], "sd_rule_ms": limits["sd_rule_ms"]}}
