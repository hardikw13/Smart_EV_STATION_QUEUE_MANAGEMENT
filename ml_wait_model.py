"""
ml_wait_model.py
---------------------------------------------------------
Lightweight runtime inference & hybrid combination service for VoltQueue.

NOTE:
  - All EDA, data cleaning, preprocessing pipeline creation, Random Forest
    training, chronological evaluation, M/M/2 comparisons, and visualizations
    live exclusively in `voltqueue_ml_model.ipynb`.
  - This module ONLY loads pre-trained artifacts from `models/` and executes
    fast inference + hybrid M/M/2 combination for the Flask web backend.
"""

from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from joblib import load as joblib_load
import joblib
import numpy as np
import pandas as pd
from sklearn.impute import SimpleImputer

PROJECT_ROOT = Path(__file__).resolve().parent
MODELS_DIR = PROJECT_ROOT / "models"
MODEL_ARTIFACT_PATH = MODELS_DIR / "wait_time_random_forest.pkl"
PREPROCESSOR_ARTIFACT_PATH = MODELS_DIR / "preprocessing_pipeline.pkl"
EVALUATION_PATH = MODELS_DIR / "ml_evaluation.json"

NUMERIC_FEATURES: List[str] = [
    "queue_count",
    "occupied_bays",
    "available_bays",
    "bay1_distance_cm",
    "bay2_distance_cm",
    "arrival_rate_vehicles_per_hour_rolling_60min",
    "avg_charging_minutes",
    "hour_of_day",
    "day_of_week",
    "is_weekend",
]

CATEGORICAL_FEATURES: List[str] = [
    "bay1_status",
    "bay2_status",
]

FEATURE_COLUMNS: List[str] = NUMERIC_FEATURES + CATEGORICAL_FEATURES

_MODEL_CACHE: Dict[str, Any] = {
    "mtime": None,
    "prep_mtime": None,
    "artifact": None,
}


def _normalize_bay_status_for_model(raw_status: Any) -> Optional[str]:
    """
    Validate and map Firebase bay status string to dataset categories
    ('EMPTY' or 'OCCUPIED'). Never infer occupancy from distance alone.
    """
    if raw_status is None:
        return None
    text = str(raw_status).strip().upper()
    if text in ("EMPTY", "CHECK", "CHECKING"):
        return "EMPTY"
    if text in ("OCCUPIED", "BUSY", "FULL", "CHARGING"):
        return "OCCUPIED"
    return None


def load_trained_artifact() -> Optional[Dict[str, Any]]:
    """
    Load saved Random Forest regressor and preprocessing pipeline artifacts
    once (reloads only if either .pkl file changed on disk).
    """
    if not MODEL_ARTIFACT_PATH.exists():
        return None
    try:
        model_mtime = MODEL_ARTIFACT_PATH.stat().st_mtime
        prep_mtime = (
            PREPROCESSOR_ARTIFACT_PATH.stat().st_mtime
            if PREPROCESSOR_ARTIFACT_PATH.exists()
            else None
        )
        if (
            _MODEL_CACHE["artifact"] is None
            or _MODEL_CACHE["mtime"] != model_mtime
            or _MODEL_CACHE["prep_mtime"] != prep_mtime
        ):
            bundle = joblib.load(MODEL_ARTIFACT_PATH)
            if PREPROCESSOR_ARTIFACT_PATH.exists():
                prep_bundle = joblib.load(PREPROCESSOR_ARTIFACT_PATH)
                if isinstance(prep_bundle, dict) and "preprocessor" in prep_bundle:
                    bundle["preprocessor"] = prep_bundle["preprocessor"]
                else:
                    bundle["preprocessor"] = prep_bundle
            _patch_sklearn_compat(bundle)
            _MODEL_CACHE["artifact"] = bundle
            _MODEL_CACHE["mtime"] = model_mtime
            _MODEL_CACHE["prep_mtime"] = prep_mtime
        return _MODEL_CACHE["artifact"]
    except Exception:
        return None


def _patch_sklearn_compat(bundle: Dict[str, Any]) -> None:
    """
    Backfill attributes (e.g. SimpleImputer._fill_dtype) when loading
    scikit-learn 1.7.x pickles under scikit-learn 1.9.x+.
    """
    prep = bundle.get("preprocessor")
    if prep is None and "pipeline" in bundle and hasattr(bundle["pipeline"], "named_steps"):
        prep = bundle["pipeline"].named_steps.get("preprocessor")
    if prep is None or not hasattr(prep, "transformers_"):
        return
    for _, transformer, _ in prep.transformers_:
        steps = [t for _, t in transformer.steps] if hasattr(transformer, "steps") else [transformer]
        for step in steps:
            if isinstance(step, SimpleImputer) and not hasattr(step, "_fill_dtype"):
                if hasattr(step, "statistics_"):
                    step._fill_dtype = step.statistics_.dtype
                elif hasattr(step, "_fit_dtype"):
                    step._fill_dtype = step._fit_dtype


def get_recommended_alpha(default_alpha: float = 0.25) -> float:
    """Resolve hybrid weight alpha from env override, model artifact, or evaluation JSON."""
    env_alpha = os.environ.get("VOLTQUEUE_HYBRID_ALPHA")
    if env_alpha is not None:
        try:
            val = float(env_alpha)
            if 0.0 <= val <= 1.0:
                return val
        except ValueError:
            pass

    artifact = load_trained_artifact()
    if artifact and artifact.get("recommended_alpha") is not None:
        return float(artifact["recommended_alpha"])

    if EVALUATION_PATH.exists():
        try:
            eval_json = json.loads(EVALUATION_PATH.read_text(encoding="utf-8"))
            alpha_val = eval_json.get("hybrid_combination", {}).get("recommended_alpha")
            if alpha_val is not None:
                return float(alpha_val)
        except Exception:
            pass

    return default_alpha


def build_live_feature_row(
    sensor_payload: Dict[str, Any],
    arrival_rate_60m: Optional[float] = None,
    avg_charging_minutes: Optional[float] = None,
    now_dt: Optional[datetime] = None,
) -> Tuple[Optional[Dict[str, Any]], Dict[str, Any]]:
    """
    Build a feature dictionary matching the training schema from Firebase
    `voltqueue/station_01/current` sensor readings.
    """
    payload = sensor_payload or {}
    bay1 = payload.get("bay1") if isinstance(payload.get("bay1"), dict) else {}
    bay2 = payload.get("bay2") if isinstance(payload.get("bay2"), dict) else {}

    bay1_status = _normalize_bay_status_for_model(bay1.get("status", payload.get("bay1_status")))
    bay2_status = _normalize_bay_status_for_model(bay2.get("status", payload.get("bay2_status")))

    if bay1_status is None or bay2_status is None:
        return None, {
            "valid": False,
            "reason": "Missing or invalid bay1/bay2 status in sensor payload.",
        }

    available_bays = int(bay1_status == "EMPTY") + int(bay2_status == "EMPTY")
    occupied_bays = 2 - available_bays

    try:
        queue_count = max(0, int(payload.get("queue", payload.get("queue_count", 0)) or 0))
    except (TypeError, ValueError):
        return None, {"valid": False, "reason": "Invalid queue count in sensor payload."}

    def _opt_float(val: Any) -> float:
        if val is None or val == "":
            return float("nan")
        try:
            num = float(val)
            return num if np.isfinite(num) else float("nan")
        except (TypeError, ValueError):
            return float("nan")

    bay1_dist = _opt_float(bay1.get("distance_cm", payload.get("bay1_distance_cm")))
    bay2_dist = _opt_float(bay2.get("distance_cm", payload.get("bay2_distance_cm")))

    dt = now_dt or datetime.now()
    hour_of_day = int(dt.hour)
    day_of_week = int(dt.weekday())
    is_weekend = 1 if day_of_week >= 5 else 0

    arr_val = _opt_float(arrival_rate_60m)
    chg_val = _opt_float(avg_charging_minutes)

    row = {
        "queue_count": queue_count,
        "occupied_bays": occupied_bays,
        "available_bays": available_bays,
        "bay1_distance_cm": bay1_dist,
        "bay2_distance_cm": bay2_dist,
        "arrival_rate_vehicles_per_hour_rolling_60min": arr_val,
        "avg_charging_minutes": chg_val,
        "hour_of_day": hour_of_day,
        "day_of_week": day_of_week,
        "is_weekend": is_weekend,
        "bay1_status": bay1_status,
        "bay2_status": bay2_status,
    }

    metadata = {
        "valid": True,
        "available_bays": available_bays,
        "occupied_bays": occupied_bays,
        "queue_count": queue_count,
        "arrival_rate_source": "live_60min_history" if not np.isnan(arr_val) else "unavailable_pipeline_imputed",
        "avg_charging_source": "recorded_sessions" if not np.isnan(chg_val) else "unavailable_pipeline_imputed",
    }
    return row, metadata


def predict_ml_wait(feature_row: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Run Random Forest inference using pre-trained saved artifacts only."""
    artifact = load_trained_artifact()
    if artifact is None:
        return {
            "ml_wait_minutes": None,
            "ml_model_status": "unavailable",
            "is_synthetic_model": True,
        }

    is_synth = bool(artifact.get("is_synthetic_dataset", True))
    if feature_row is None:
        return {
            "ml_wait_minutes": None,
            "ml_model_status": "invalid_features",
            "is_synthetic_model": is_synth,
        }

    try:
        cols = artifact.get("feature_columns", FEATURE_COLUMNS)
        input_df = pd.DataFrame([{col: feature_row.get(col) for col in cols}], columns=cols)

        if "preprocessor" in artifact and "regressor" in artifact:
            X_transformed = artifact["preprocessor"].transform(input_df)
            raw_pred = float(artifact["regressor"].predict(X_transformed)[0])
        elif "pipeline" in artifact:
            raw_pred = float(artifact["pipeline"].predict(input_df)[0])
        else:
            raise ValueError("Loaded artifact lacks both (preprocessor, regressor) and pipeline.")

        if not np.isfinite(raw_pred):
            raise ValueError("Non-finite prediction")

        clamped = round(max(0.0, raw_pred), 2)
        return {
            "ml_wait_minutes": clamped,
            "ml_model_status": "ready_synthetic" if is_synth else "ready",
            "is_synthetic_model": is_synth,
        }
    except Exception:
        return {
            "ml_wait_minutes": None,
            "ml_model_status": "error",
            "is_synthetic_model": is_synth,
        }


def combine_wait_predictions(
    mm2_wait_minutes: Optional[float],
    ml_wait_minutes: Optional[float],
    alpha: Optional[float] = None,
    features_valid: bool = True,
    iot_connected: bool = False,
    ml_model_status: str = "unavailable",
) -> Dict[str, Any]:
    """
    Combine M/M/2 and Random Forest predictions:
      final_wait = alpha * mm2_wait + (1 - alpha) * ml_wait

    Handles disconnected IoT, missing ML artifact, or invalid inputs safely.
    """
    w_alpha = get_recommended_alpha() if alpha is None else float(alpha)
    w_alpha = max(0.0, min(1.0, w_alpha))

    mm2_valid = (
        mm2_wait_minutes is not None
        and np.isfinite(float(mm2_wait_minutes))
        and float(mm2_wait_minutes) >= 0.0
    )
    ml_valid = (
        features_valid
        and ml_wait_minutes is not None
        and np.isfinite(float(ml_wait_minutes))
    )

    mm2_clamped = round(max(0.0, float(mm2_wait_minutes)), 2) if mm2_valid else None
    ml_clamped = round(max(0.0, float(ml_wait_minutes)), 2) if ml_valid else None

    if not iot_connected:
        if mm2_clamped is not None:
            return {
                "mm2_wait_minutes": mm2_clamped,
                "ml_wait_minutes": None,
                "final_wait_minutes": mm2_clamped,
                "prediction_source": "mm2_fallback_offline",
                "ml_model_status": ml_model_status,
                "iot_connected": False,
                "alpha": w_alpha,
            }
        return {
            "mm2_wait_minutes": None,
            "ml_wait_minutes": None,
            "final_wait_minutes": None,
            "prediction_source": "unavailable",
            "ml_model_status": ml_model_status,
            "iot_connected": False,
            "alpha": w_alpha,
        }

    if mm2_clamped is not None and ml_clamped is not None:
        combined = round(max(0.0, w_alpha * mm2_clamped + (1.0 - w_alpha) * ml_clamped), 2)
        return {
            "mm2_wait_minutes": mm2_clamped,
            "ml_wait_minutes": ml_clamped,
            "final_wait_minutes": combined,
            "prediction_source": "hybrid_mm2_ml",
            "ml_model_status": ml_model_status,
            "iot_connected": True,
            "alpha": w_alpha,
        }

    if mm2_clamped is not None:
        return {
            "mm2_wait_minutes": mm2_clamped,
            "ml_wait_minutes": None,
            "final_wait_minutes": mm2_clamped,
            "prediction_source": "mm2_only",
            "ml_model_status": ml_model_status,
            "iot_connected": True,
            "alpha": w_alpha,
        }

    if ml_clamped is not None:
        return {
            "mm2_wait_minutes": None,
            "ml_wait_minutes": ml_clamped,
            "final_wait_minutes": ml_clamped,
            "prediction_source": "ml_only",
            "ml_model_status": ml_model_status,
            "iot_connected": True,
            "alpha": w_alpha,
        }

    return {
        "mm2_wait_minutes": None,
        "ml_wait_minutes": None,
        "final_wait_minutes": None,
        "prediction_source": "unavailable",
        "ml_model_status": ml_model_status,
        "iot_connected": True,
        "alpha": w_alpha,
    }
