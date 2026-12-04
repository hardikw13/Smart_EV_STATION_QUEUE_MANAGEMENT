# VoltQueue Random Forest & Hybrid Model Testing Report

**Generated:** `2026-12-04 17:17`  
**Model Artifact:** `models/wait_time_random_forest.pkl`  
**Evaluation Metadata:** `models/ml_evaluation.json`  
**Dataset:** `voltqueue_5_month_synthetic_dataset_5min.csv` (`44,064` total rows)

> **IMPORTANT — Synthetic Dataset Notice:**  
> The Random Forest model and evaluation dataset are **synthetic** (`is_synthetic: true`). The MAE, RMSE, and $R^2$ metrics below measure fit against `actual_wait_minutes_synthetic_target` on the held-out chronological synthetic test split and **do not prove real-world hardware accuracy**. Real ESP32 hardware readings and user charging sessions are logged separately in `database/live_history.db` (`LIVE_HARDWARE` and `LIVE_SESSION`) for future retraining.

---

## Executive Summary & Test Status Matrix

| Test | Test Case | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- |
| **TEST 1** | Model evaluation on held-out chronological test set (`8,813` rows) | Compute MAE, RMSE, $R^2$; verify `0` negative/invalid outputs; inspect 20 records | MAE = `6.7031` min, RMSE = `11.2034` min, $R^2$ = `0.9387`; `0` negative & `0` non-finite raw outputs | **PASS** (synthetic test set) |
| **TEST 2** | 5 station scenarios via `build_live_feature_row` + `predict_ml_wait` | Sensible, finite, non-negative predicted wait times | `0.0`, `0.0`, `43.1`, `101.57`, `65.26` min (see Scenario 5 note) | **PASS** (with note) |
| **TEST 3** | M/M/2 vs Random Forest comparison on all `8,813` test rows | Compute MAE, RMSE, $R^2$ and per-record errors for both models | RF (`6.7031` MAE / `11.2034` RMSE / `0.9387` $R^2$) outperforms CSV M/M/2 (`13.0417` / `24.6297` / `0.7039`) and `queue_model.py` (`13.0995` / `24.7745` / `0.7004`) | **PASS** (synthetic test set) |
| **TEST 4** | Hybrid formula `final_wait = alpha * mm2_wait + (1 - alpha) * ml_wait` | `mm2=22, ml=27, alpha=0.5` $\to$ `24.5` min; valid `alpha` sweep & invalid fallback handling | `24.5` exact; out-of-range `alpha` clamped `[0, 1]`; invalid/offline ML falls back cleanly to M/M/2 | **PASS** |
| **TEST 5** | Live Firebase RTDB read & feature conversion verification | Fetch `voltqueue/station_01/current.json` and map into 12 ML features | Unauthenticated REST fetch returned `HTTP Error 401: Unauthorized` (RTDB protected by Firebase security rules). Feature mapping verified in source code only. | **BLOCKED (Auth Required)** |
| **TEST 6** | Model robustness checks (7 failure/edge categories) | Graceful handling without server errors or invalid numbers | All 7 cases handled cleanly (`mm2_only`, `mm2_fallback_offline`, `invalid_features`, pipeline imputation, output clamping) | **PASS** |

---

## TEST 1: Chronological Model Evaluation

- **Split Configuration (`ml_wait_model.py`):**
  - Total rows: `44,064`
  - Chronological training set (first 80%): `35,251` rows (`2026-07-04 00:00:00` to `2026-11-03 09:30:00`)
  - Chronological validation slice for `alpha` selection (last 20% of training): `7,051` rows (`recommended_alpha = 0.0`, validation MAE = `7.6290` min)
  - Held-out chronological test set (final 20%, unseen during training): `8,813` rows (`2026-11-03 09:35:00` to `2026-12-03 23:55:00`)
- **Random Forest Test Accuracy:**
  - **MAE:** `6.7031` minutes
  - **RMSE:** `11.2034` minutes
  - **$R^2$ Score:** `0.9387`
  - **Raw Negative Predictions:** `0` / `8,813`
  - **Raw Non-Finite Predictions (`NaN` / `Inf`):** `0` / `8,813`

---

## TEST 2: Station Scenario Predictions

Fixed test context used for scenario comparison:  
`hour_of_day = 14`, `day_of_week = 4` (Friday), `is_weekend = 0`, `arrival_rate_vehicles_per_hour_rolling_60min = 3.0`, `avg_charging_minutes = 30.0`.

| Scenario | `bay1_status` (`distance_cm`) | `bay2_status` (`distance_cm`) | `occupied_bays` | `available_bays` | `queue_count` | Predicted Wait (`ml_wait_minutes`) | `ml_model_status` |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1. Both bays empty & `queue = 0` | `EMPTY` (`50.0`) | `EMPTY` (`52.0`) | `0` | `2` | `0` | **`0.0` min** | `ready_synthetic` |
| 2. One bay occupied & `queue = 0` | `OCCUPIED` (`9.5`) | `EMPTY` (`48.0`) | `1` | `1` | `0` | **`0.0` min** | `ready_synthetic` |
| 3. Both bays occupied & `queue = 2` | `OCCUPIED` (`9.5`) | `OCCUPIED` (`10.2`) | `2` | `0` | `2` | **`43.1` min** | `ready_synthetic` |
| 4. Both bays occupied & `queue = 5` | `OCCUPIED` (`9.5`) | `OCCUPIED` (`10.2`) | `2` | `0` | `5` | **`101.57` min** | `ready_synthetic` |
| 5. One bay available & `queue = 3` | `EMPTY` (`46.0`) | `OCCUPIED` (`10.2`) | `1` | `1` | `3` | **`65.26` min** | `ready_synthetic` |

**Scenario 5 Observation:** Because FIFO steady-state synthetic records almost never contain `queue_count > 0` while `available_bays > 0`, and `queue_count` holds `0.964123` feature importance in the Random Forest (`models/feature_importance.json`), the model predicts `65.26` min rather than immediately assigning a queued vehicle to the free bay.

---

## TEST 3: M/M/2 vs. Random Forest Comparison (`8,813` Held-Out Test Rows)

| Model | MAE (min) | RMSE (min) | $R^2$ |
| --- | ---: | ---: | ---: |
| **Random Forest ML (`ml_wait_model.py`)** | `6.7031` | `11.2034` | `0.9387` |
| **Dataset Baseline (`mm2_wait_estimate_minutes`)** | `13.0417` | `24.6297` | `0.7039` |
| **Live Function (`queue_model.estimate_wait_time`)** | `13.0995` | `24.7745` | `0.7004` |

### Actual vs. Predicted Waiting Times (20 Evenly Spaced Test Records)

| Test Index | Timestamp | Queue | Avail Bays | Actual (min) | RF Pred | RF \|Error\| | CSV M/M/2 | CSV M/M/2 \|Error\| | `queue_model.py` | `queue_model.py` \|Error\| |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `0` | `2026-11-03 09:35` | `3` | `0` | `63.01` | `64.12` | `1.11` | `68.00` | `4.99` | `68.00` | `4.99` |
| `463` | `2026-11-05 00:10` | `3` | `0` | `75.21` | `70.88` | `4.33` | `68.00` | `7.21` | `68.00` | `7.21` |
| `927` | `2026-11-06 14:50` | `0` | `0` | `17.73` | `14.38` | `3.35` | `17.00` | `0.73` | `17.00` | `0.73` |
| `1391` | `2026-11-08 05:30` | `0` | `2` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `1855` | `2026-11-09 20:10` | `5` | `0` | `114.89` | `101.17` | `13.72` | `102.00` | `12.89` | `102.00` | `12.89` |
| `2318` | `2026-11-11 10:45` | `0` | `2` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `2782` | `2026-11-13 01:25` | `0` | `1` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `3246` | `2026-11-14 16:05` | `4` | `0` | `95.46` | `93.47` | `1.99` | `85.00` | `10.46` | `85.00` | `10.46` |
| `3710` | `2026-11-16 06:45` | `0` | `1` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `4174` | `2026-11-17 21:25` | `5` | `0` | `85.68` | `93.47` | `7.79` | `102.00` | `16.32` | `102.00` | `16.32` |
| `4637` | `2026-11-19 12:00` | `4` | `0` | `117.70` | `78.33` | `39.37` | `88.52` | `29.18` | `89.00` | `28.70` |
| `5101` | `2026-11-21 02:40` | `0` | `2` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `5565` | `2026-11-22 17:20` | `0` | `1` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `6029` | `2026-11-24 08:00` | `1` | `0` | `33.07` | `27.80` | `5.27` | `34.00` | `0.93` | `34.00` | `0.93` |
| `6493` | `2026-11-25 22:40` | `1` | `0` | `14.22` | `32.57` | `18.35` | `34.00` | `19.78` | `34.00` | `19.78` |
| `6956` | `2026-11-27 13:15` | `5` | `0` | `83.24` | `101.63` | `18.39` | `102.00` | `18.76` | `102.00` | `18.76` |
| `7420` | `2026-11-29 03:55` | `0` | `1` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `7884` | `2026-11-30 18:35` | `0` | `0` | `15.83` | `17.70` | `1.87` | `17.00` | `1.17` | `17.00` | `1.17` |
| `8348` | `2026-12-02 09:15` | `4` | `0` | `83.01` | `88.81` | `5.80` | `85.00` | `1.99` | `85.00` | `1.99` |
| `8812` | `2026-12-03 23:55` | `3` | `0` | `65.59` | `60.91` | `4.68` | `68.00` | `2.41` | `68.00` | `2.41` |

---

## TEST 4: Hybrid Prediction Verification (`combine_wait_predictions`)

Formula tested: `final_wait = alpha * mm2_wait + (1 - alpha) * ml_wait` (`ml_wait_model.py`).  
Runtime artifact value (`models/ml_evaluation.json`): `recommended_alpha = 0.0` (can be overridden via `VOLTQUEUE_HYBRID_ALPHA` or request parameter `alpha`).

| Test Case (`mm2_wait`, `ml_wait`, `alpha`) | Expected `final_wait_minutes` | Actual `final_wait_minutes` | `prediction_source` | Status |
| --- | ---: | ---: | --- | --- |
| `mm2=22, ml=27, alpha=0.5` | `24.5` | `24.5` | `hybrid_mm2_ml` | **PASS** |
| `mm2=22, ml=27, alpha=0.0` | `27.0` | `27.0` | `hybrid_mm2_ml` (`alpha=0.0`) | **PASS** |
| `mm2=22, ml=27, alpha=0.25` | `25.75` | `25.75` | `hybrid_mm2_ml` (`alpha=0.25`) | **PASS** |
| `mm2=22, ml=27, alpha=0.75` | `23.25` | `23.25` | `hybrid_mm2_ml` (`alpha=0.75`) | **PASS** |
| `mm2=22, ml=27, alpha=1.0` | `22.0` | `22.0` | `hybrid_mm2_ml` (`alpha=1.0`) | **PASS** |
| `alpha=-0.5` (clamped) | `27.0` (`alpha=0.0`) | `27.0` | `hybrid_mm2_ml` (`alpha=0.0`) | **PASS** |
| `alpha=1.5` (clamped) | `22.0` (`alpha=1.0`) | `22.0` | `hybrid_mm2_ml` (`alpha=1.0`) | **PASS** |
| `ml=None` / `NaN` / `Inf` / `features_valid=False` | `22.0` (`mm2_only`) | `22.0` (`ml_wait_minutes=None`) | `mm2_only` | **PASS** |
| `ml=-5.0`, `alpha=0.5` | Clamped `ml=0.0` $\to$ `11.0` | `11.0` (`ml_wait_minutes=0.0`) | `hybrid_mm2_ml` | **PASS** |
| `mm2=None`, `ml=27` | `27.0` (`ml_only`) | `27.0` | `ml_only` | **PASS** |
| `mm2=None`, `ml=None` | `None` (`unavailable`) | `None` | `unavailable` | **PASS** |

---

## TEST 5: Live Firebase Integration Verification

- **Live Endpoint Check:** Attempting to read `https://voltqueue-b6aad-default-rtdb.firebaseio.com/voltqueue/station_01/current.json` without authentication returned **`urllib.error.HTTPError: HTTP Error 401: Unauthorized`** due to Firebase Realtime Database authentication rules. Live hardware payloads were therefore not fetched in an unauthenticated test script and no synthetic readings were substituted as live readings.
- **Code-Level Pipeline Mapping (`firebase_service.js` $\to$ `app.js` $\to$ `ml_wait_model.py`):**
  - `voltqueue/station_01/current` fields `bay1.status`, `bay2.status`, `bay1.distance_cm`, `bay2.distance_cm`, `queue`, `entry`, and `exit` flow from authenticated browser sessions (`firebase_service.js`) to `POST /api/predict/wait` (`app.js` $\to$ `app.py` $\to$ `build_live_feature_row`).
  - **Code observation:** `firebase_service.js` coerces `Number(raw.bay1.distance_cm) || 0` and `Number(raw.bay2.distance_cm) || 0`, so missing distance values in RTDB would arrive as `0` cm rather than `null`/`NaN`.

---

## TEST 6: Model Robustness & Fallback Testing

| Robustness Scenario | Observed Output | Status |
| --- | --- | --- |
| Empty JSON `{ "iot_connected": true }` to `POST /api/predict/wait` | HTTP `200`; `feature_metadata.valid = False`; fallback `prediction_source = "mm2_only"`, `final_wait_minutes = 0.0`, `ml_wait_minutes = None` | **PASS** |
| Minimal valid sensors (missing `arrival_rate_60m`, `avg_charging_minutes`, distances) | Pipeline `SimpleImputer` fills missing numeric values (`arrival_rate_source = "unavailable_pipeline_imputed"`); predicts `28.08` min | **PASS** |
| Invalid `bay1.status = "FAULT"` or `queue = "bad"` | `build_live_feature_row` marks `valid = False`; `predict_ml_wait` returns `ml_wait_minutes = None`, `ml_model_status = "invalid_features"` | **PASS** |
| Non-numeric `distance_cm = "abc"` | `distance_cm` converted to `NaN` & pipeline-imputed; predicts `42.69` min | **PASS** |
| Empty queue (`EMPTY`, `EMPTY`, `queue = 0`) via `POST /api/predict/wait` | `mm2_wait_minutes = 0.0`, `ml_wait_minutes = 0.0`, `final_wait_minutes = 0.0`, `prediction_source = "hybrid_mm2_ml"` | **PASS** |
| Both bays occupied (`OCCUPIED`, `OCCUPIED`, `queue = 2`) via `POST /api/predict/wait` | `mm2_wait_minutes = 45.0`, `ml_wait_minutes = 44.79`, `final_wait_minutes = 44.79`, `prediction_source = "hybrid_mm2_ml"` | **PASS** |
| Missing `.pkl` model file simulation via `POST /api/predict/wait` | HTTP `200`; `ml_model_status = "unavailable"`, `ml_wait_minutes = None`, `final_wait_minutes = 45.0`, `prediction_source = "mm2_only"` | **PASS** |
| Disconnected Firebase / IoT (`iot_connected = False`) via `POST /api/predict/wait` | HTTP `200`; skips ML inference (`ml_wait_minutes = None`), `prediction_source = "mm2_fallback_offline"`, `final_wait_minutes = 45.0` | **PASS** |
| Simulated negative (`-12.34`) and `NaN` raw model output | `-12.34` clamped to `0.0`; `NaN` caught cleanly (`ml_wait_minutes = None`, `ml_model_status = "error"`) | **PASS** |
