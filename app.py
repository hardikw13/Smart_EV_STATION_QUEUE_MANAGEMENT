"""
app.py
---------------------------------------------------------
Main Python Flask server for the VoltQueue EV Charging Web App.

Features:
  - Serves HTML/CSS/Vanilla JS frontend
  - Provides 2-bay station state and sensor-detected queue count APIs
  - Computes waiting-time estimates separately via queue_model.py
  - Supports NodeMCU sensor updates at POST /api/iot/sensor
    (planned production flow: NodeMCU -> Firebase -> Web App)
  - Supports simple demo Login/Sign Up/Profile APIs
  - Clearly marks data as DEMO until Firebase/live sensors are connected
"""

from datetime import datetime
from flask import Flask, jsonify, make_response, render_template, request

from database.db import (
    get_live_rolling_arrival_rate,
    get_live_service_metrics,
    get_recorded_avg_charging_minutes,
    get_sqlite_connection,
    log_charging_session_event,
    log_live_hardware_observation,
)
from ml_wait_model import (
    build_live_feature_row,
    combine_wait_predictions,
    load_trained_artifact,
    predict_ml_wait,
)
from queue_model import (
    estimate_personal_wait_time,
    estimate_wait_time,
    format_duration,
)
from sample_data import get_initial_stations, get_initial_users

app = Flask(__name__, template_folder="templates", static_folder="static")
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0

# Warm up trained ML artifact once at startup (never retrain inside request handlers)
load_trained_artifact()

# In-memory demo state initialized from sample_data.py
STATIONS = get_initial_stations()
USERS = get_initial_users()

APP_META = {
    "dataSource": "demo",
    "isDemo": True,
    "firebaseConfigured": False,
    "iotConnected": False,
    "lastUpdated": datetime.now().strftime("%I:%M:%S %p"),
}


def find_station(station_id: str):
    return next((s for s in STATIONS if s["id"] == station_id), None)


def public_user(user_dict: dict) -> dict:
    return {k: v for k, v in user_dict.items() if k != "password"}


def enrich_station(station: dict) -> dict:
    available_bays = sum(1 for b in station["bays"] if b["status"] == "Available")
    occupied_bays = len(station["bays"]) - available_bays
    queue_count = int(station.get("queueCount", 0))
    wait_info = estimate_wait_time(
        available_bays=available_bays,
        queue_count=queue_count,
        arrival_rate=station.get("arrivalRate", 3.0),
        service_rate=station.get("serviceRate", 2.0),
    )
    return {
        **station,
        "availableBays": available_bays,
        "occupiedBays": occupied_bays,
        "totalBays": len(station["bays"]),
        "waitMinutes": wait_info["waitMinutes"],
        "waitLabel": wait_info["waitLabel"],
    }


# ==================== FRONTEND ROUTE ====================
@app.route("/")
def index():
    return render_template("index.html")


# ==================== STATIONS & DASHBOARD API ====================
@app.route("/api/state", methods=["GET"])
def api_state():
    resp = make_response(jsonify({
        "meta": APP_META,
        "stations": [enrich_station(s) for s in STATIONS],
        "mlModelStatus": "ready_synthetic" if load_trained_artifact() is not None else "unavailable",
    }))
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


@app.route("/api/stations", methods=["GET"])
def api_stations():
    return jsonify({"stations": [enrich_station(s) for s in STATIONS]})


@app.route("/api/queue/personal-wait", methods=["POST"])
def api_personal_wait():
    """Calculate personalized M/M/2 wait time using queue_model.py."""
    data = request.get_json(silent=True) or {}
    try:
        result = estimate_personal_wait_time(
            vehicles_ahead=int(data.get("vehicles_ahead", 0)),
            available_bays=int(data.get("available_bays", 0)),
            occupied_bays=data.get("occupied_bays"),
            arrival_rate=float(data.get("arrival_rate", 3.0)),
            service_rate=float(data.get("service_rate", 2.0)),
            avg_service_minutes=data.get("avg_service_minutes"),
        )
        return jsonify(result)
    except (TypeError, ValueError) as exc:
        return jsonify({"error": f"Invalid queue parameters: {exc}"}), 400


# ==================== CAR CATALOG SEARCH API ====================
@app.route("/api/cars", methods=["GET"])
def api_cars():
    """Search car manufacturer, model, and variant from local SQLite car_models."""
    search = (request.args.get("search") or "").strip()
    if not search:
        return jsonify({"query": "", "cars": []})

    conn = get_sqlite_connection(create_if_missing=False)
    if conn is None:
        return jsonify({
            "error": "Local car catalog database is not initialized. Run python database/import_car_catalog.py first.",
            "dbConnected": False,
            "cars": [],
        }), 503

    pattern = f"%{search}%"
    try:
        table_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'car_models';"
        ).fetchone()
        if not table_exists:
            return jsonify({
                "error": "car_models table not found in local SQLite database. Run python database/import_car_catalog.py.",
                "dbConnected": False,
                "cars": [],
            }), 503

        rows = conn.execute(
            """
            SELECT
                car_id,
                make,
                model,
                variant,
                battery_capacity_kwh,
                energy_consumption_kwh_per_km,
                real_world_range_km
            FROM car_models
            WHERE LOWER(make) LIKE LOWER(?)
               OR LOWER(model) LIKE LOWER(?)
               OR LOWER(COALESCE(variant, '')) LIKE LOWER(?)
               OR LOWER(TRIM(make || ' ' || model || ' ' || COALESCE(variant, ''))) LIKE LOWER(?)
            ORDER BY make COLLATE NOCASE ASC, model COLLATE NOCASE ASC, COALESCE(variant, '') COLLATE NOCASE ASC
            LIMIT 20;
            """,
            (pattern, pattern, pattern, pattern),
        ).fetchall()

        cars = [
            {
                "carId": row["car_id"],
                "manufacturer": row["make"],
                "model": row["model"],
                "variant": row["variant"] or "",
                "batteryCapacityKwh": float(row["battery_capacity_kwh"])
                if row["battery_capacity_kwh"] is not None
                else None,
                "energyConsumptionKwhPerKm": float(row["energy_consumption_kwh_per_km"])
                if row["energy_consumption_kwh_per_km"] is not None
                else None,
                "realWorldRangeKm": float(row["real_world_range_km"])
                if row["real_world_range_km"] is not None
                else None,
            }
            for row in rows
        ]
        return jsonify({"query": search, "cars": cars})
    except Exception as exc:
        return jsonify({
            "error": f"Failed to search local car catalog: {exc}",
            "dbConnected": True,
            "cars": [],
        }), 500
    finally:
        try:
            conn.close()
        except Exception:
            pass


# ==================== IOT SENSOR ENDPOINT (ESP32) ====================
@app.route("/api/iot/sensor", methods=["POST"])
def api_iot_sensor():
    """
    Endpoint for receiving ESP32 + IR sensor payloads
    (or Firebase sync) for the prototype station.

    Expected JSON payload examples:
      {"station_id": "stn-1", "bay_id": 1, "ir_detected": true, "queue_count": 2}
    or:
      {"bay_id": 2, "event": "available"}
    """
    data = request.get_json(silent=True) or {}
    station_id = data.get("station_id", "stn-1")
    bay_id = data.get("bay_id")

    station = find_station(station_id)
    if not station:
        return jsonify({"error": f"Station '{station_id}' not found"}), 404

    if bay_id is not None:
        try:
            bay_id = int(bay_id)
        except ValueError:
            return jsonify({"error": "bay_id must be 1 or 2"}), 400

        bay = next((b for b in station["bays"] if b["id"] == bay_id), None)
        if not bay:
            return jsonify({"error": f"Bay {bay_id} not found (prototype has 2 bays)"}), 404

        if "ir_detected" in data:
            occupied = bool(data["ir_detected"])
        elif "event" in data:
            event_str = str(data["event"]).strip().lower()
            if event_str in ("occupied", "entry", "busy", "1", "true"):
                occupied = True
            elif event_str in ("available", "exit", "free", "0", "false"):
                occupied = False
            else:
                return jsonify({"error": "Invalid event value. Use 'occupied' or 'available'."}), 400
        else:
            return jsonify({"error": "Provide 'ir_detected' (boolean) or 'event' ('occupied'/'available')"}), 400

        bay["status"] = "Occupied" if occupied else "Available"
        bay["sensorState"] = "Vehicle detected (ESP32)" if occupied else "Bay clear (ESP32)"

    if "queue_count" in data:
        try:
            station["queueCount"] = max(0, int(data["queue_count"]))
        except ValueError:
            return jsonify({"error": "queue_count must be an integer"}), 400

    station["isDemo"] = False
    APP_META["dataSource"] = "iot"
    APP_META["isDemo"] = False
    APP_META["iotConnected"] = True
    APP_META["lastUpdated"] = datetime.now().strftime("%I:%M:%S %p")

    return jsonify({
        "status": "ok",
        "station": enrich_station(station),
    })


# ==================== USER AUTHENTICATION (DEMO) ====================
@app.route("/api/auth/login", methods=["POST"])
def api_auth_login():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""

    if not email or len(password) < 6:
        return jsonify({"error": "Valid email and password (6+ chars) are required."}), 400

    user = USERS.get(email)
    if not user or user["password"] != password:
        return jsonify({"error": "Invalid email or password. Try aarav@evuser.com / ev123456."}), 401

    return jsonify({"user": public_user(user)})


@app.route("/api/auth/signup", methods=["POST"])
def api_auth_signup():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    email = (data.get("email") or "").strip().lower()
    vehicle = (data.get("vehicle") or "EV Vehicle").strip()
    password = data.get("password") or ""

    if len(name) < 2:
        return jsonify({"error": "Full name must be at least 2 characters."}), 400
    if "@" not in email or "." not in email:
        return jsonify({"error": "Please enter a valid email address."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters."}), 400
    if email in USERS:
        return jsonify({"error": "An account with this email already exists."}), 409

    USERS[email] = {
        "name": name,
        "email": email,
        "password": password,  # Demo prototype only
        "vehicle": vehicle,
        "connector": "CCS2 (DC Fast)",
    }
    return jsonify({"user": public_user(USERS[email])}), 201


@app.route("/api/auth/profile", methods=["POST"])
def api_auth_profile():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()

    user = USERS.get(email)
    if not user:
        return jsonify({"error": "User not found"}), 404

    user["vehicle"] = (data.get("vehicle") or user["vehicle"]).strip()
    user["connector"] = data.get("connector") or user["connector"]

    return jsonify({"user": public_user(user)})


# ==================== HYBRID ML + M/M/2 PREDICTION API ====================
STALE_SENSOR_MAX_AGE_SECONDS = 86400  # 24h so event-driven ESP32 updates stay active


def _extract_sensor_timestamp(data: dict):
    """
    Parse optional sensor timestamp (epoch seconds/ms or ISO string) and determine
    whether the reading is stale (> STALE_SENSOR_MAX_AGE_SECONDS old).
    Ignores non-epoch values (e.g. ESP32 millis() before 2020).
    Returns: (sensor_dt_or_None, is_stale_bool, age_seconds_or_None)
    """
    raw_ts = (
        data.get("sensor_updated_at")
        if data.get("sensor_updated_at") is not None
        else data.get("updated_at")
        if data.get("updated_at") is not None
        else data.get("timestamp")
        if data.get("timestamp") is not None
        else data.get("ts")
    )
    if raw_ts is None or raw_ts == "":
        return None, False, None

    sensor_dt = None
    try:
        if isinstance(raw_ts, (int, float)) or str(raw_ts).strip().replace(".", "", 1).isdigit():
            ts_num = float(raw_ts)
            if ts_num > 1e12:
                ts_num /= 1000.0
            if ts_num < 1577836800:  # Before 2020-01-01 (likely ESP32 millis(), not epoch)
                return None, False, None
            sensor_dt = datetime.fromtimestamp(ts_num)
        else:
            sensor_dt = datetime.fromisoformat(str(raw_ts).replace("Z", "+00:00")).replace(tzinfo=None)
            if sensor_dt.year < 2020:
                return None, False, None
    except (TypeError, ValueError, OSError):
        return None, False, None

    age_seconds = (datetime.now() - sensor_dt).total_seconds()
    is_stale = age_seconds > STALE_SENSOR_MAX_AGE_SECONDS
    return sensor_dt, is_stale, round(age_seconds, 1)


@app.route("/api/predict/wait", methods=["POST"])
def api_predict_wait():
    """
    Combine classical 2-bay M/M/2 queueing wait prediction (queue_model.py)
    with the trained Random Forest ML model (ml_wait_model.py).

    Returns separate predictions:
      - mm2_wait_minutes
      - ml_wait_minutes
      - final_wait_minutes
      - prediction_source
      - ml_model_status
      - iot_connected
    """
    data = request.get_json(silent=True) or {}
    station_id = str(data.get("station_id") or "station_01").strip() or "station_01"
    requested_iot = bool(data.get("iot_connected", False))
    sensor_dt, sensor_stale, sensor_age_seconds = _extract_sensor_timestamp(data)
    iot_connected = requested_iot and (not sensor_stale)

    # Build normalized sensor dict matching build_live_feature_row expectations
    sensor_payload = {
        "bay1": data.get("bay1") if isinstance(data.get("bay1"), dict) else {
            "status": data.get("bay1_status"),
            "distance_cm": data.get("bay1_distance_cm"),
        },
        "bay2": data.get("bay2") if isinstance(data.get("bay2"), dict) else {
            "status": data.get("bay2_status"),
            "distance_cm": data.get("bay2_distance_cm"),
        },
        "queue": data.get("queue", data.get("queue_count")),
        "entry": data.get("entry", data.get("entry_count")),
        "exit": data.get("exit", data.get("exit_count")),
        "available_bays": data.get("available_bays"),
        "occupied_bays": data.get("occupied_bays"),
    }

    # Derive arrival rate and avg charging duration ONLY from recorded SQLite live history
    hist_metrics = get_live_service_metrics(station_id=station_id, window_minutes=60, session_limit=30)
    recorded_arrival_rate = hist_metrics["arrival_rate_per_hour"]
    recorded_avg_charge = hist_metrics["avg_charging_minutes"]

    feature_row, feature_meta = build_live_feature_row(
        sensor_payload,
        arrival_rate_60m=recorded_arrival_rate,
        avg_charging_minutes=recorded_avg_charge,
        now_dt=sensor_dt,
    )

    # Always compute classical 2-bay M/M/2 estimate using queue_model.py
    if feature_row is not None:
        avail_bays = int(feature_row["available_bays"])
        occ_bays = int(feature_row["occupied_bays"])
        queue_count = int(feature_row["queue_count"])
    else:
        raw_avail = data.get("available_bays")
        raw_occ = data.get("occupied_bays")
        raw_q = data.get("queue_count", data.get("queue", 0))
        try:
            avail_bays = max(0, min(2, int(raw_avail))) if raw_avail is not None else 2
        except (TypeError, ValueError):
            avail_bays = 2
        try:
            occ_bays = max(0, min(2, int(raw_occ))) if raw_occ is not None else (2 - avail_bays)
        except (TypeError, ValueError):
            occ_bays = 2 - avail_bays
        try:
            queue_count = max(0, int(raw_q))
        except (TypeError, ValueError):
            queue_count = 0

    # Documented dataset-median fallback rates when live history is insufficient,
    # ensuring both M/M/2 and Random Forest evaluate on consistent station assumptions.
    DEFAULT_ARRIVAL_RATE = 2.0
    DEFAULT_AVG_CHARGE_MIN = 34.0
    if recorded_arrival_rate is not None:
        mm2_arrival_rate = float(recorded_arrival_rate)
        arrival_rate_source = "historical_live"
    elif data.get("arrival_rate") is not None:
        mm2_arrival_rate = max(0.0, float(data.get("arrival_rate")))
        arrival_rate_source = "request_parameter"
    else:
        mm2_arrival_rate = DEFAULT_ARRIVAL_RATE
        arrival_rate_source = "documented_dataset_median_fallback"

    if recorded_avg_charge is not None and recorded_avg_charge > 0:
        mm2_service_rate = round(60.0 / float(recorded_avg_charge), 4)
        service_rate_source = "historical_live"
    elif data.get("service_rate") is not None and float(data.get("service_rate")) > 0:
        mm2_service_rate = float(data.get("service_rate"))
        service_rate_source = "request_parameter"
    else:
        mm2_service_rate = round(60.0 / DEFAULT_AVG_CHARGE_MIN, 4)
        service_rate_source = "documented_dataset_median_fallback"

    vehicles_ahead_raw = data.get("vehicles_ahead")
    effective_ahead = queue_count
    try:
        if vehicles_ahead_raw is not None:
            effective_ahead = max(0, int(vehicles_ahead_raw))
    except (TypeError, ValueError):
        effective_ahead = queue_count

    mm2_station_res = estimate_wait_time(
        available_bays=avail_bays,
        queue_count=effective_ahead,
        arrival_rate=mm2_arrival_rate,
        service_rate=mm2_service_rate,
    )
    if vehicles_ahead_raw is not None:
        try:
            mm2_res = estimate_personal_wait_time(
                vehicles_ahead=effective_ahead,
                available_bays=avail_bays,
                occupied_bays=occ_bays,
                arrival_rate=mm2_arrival_rate,
                service_rate=mm2_service_rate,
                avg_service_minutes=recorded_avg_charge if recorded_avg_charge is not None else (60.0 / mm2_service_rate),
            )
        except (TypeError, ValueError):
            mm2_res = mm2_station_res
    else:
        mm2_res = mm2_station_res

    mm2_wait_minutes = mm2_res.get("waitMinutes", 0)

    # Physical station invariant: if an empty bay is immediately available
    # for the next driver (available_bays > effective_ahead), wait is 0 min.
    immediate_bay_free = avail_bays > effective_ahead

    # Run ML inference ONLY when live IoT is connected and feature extraction succeeded
    if iot_connected and feature_row is not None:
        if immediate_bay_free:
            artifact_loaded = load_trained_artifact() is not None
            ml_res = {
                "ml_wait_minutes": 0.0 if artifact_loaded else None,
                "ml_model_status": "ready_synthetic" if artifact_loaded else "unavailable",
                "is_synthetic_model": True,
            }
        else:
            ml_res = predict_ml_wait(feature_row)
    else:
        artifact_loaded = load_trained_artifact() is not None
        ml_res = {
            "ml_wait_minutes": None,
            "ml_model_status": "ready_synthetic" if artifact_loaded else "unavailable",
            "is_synthetic_model": True,
        }

    combined = combine_wait_predictions(
        mm2_wait_minutes=mm2_wait_minutes,
        ml_wait_minutes=ml_res["ml_wait_minutes"],
        alpha=data.get("alpha"),
        features_valid=(feature_row is not None),
        iot_connected=iot_connected,
        ml_model_status=ml_res["ml_model_status"],
    )
    if sensor_stale and combined.get("prediction_source") == "mm2_fallback_offline":
        combined["prediction_source"] = "mm2_fallback_stale"

    # Log genuine live hardware observation into SQLite when IoT is connected
    logged_observation = False
    if iot_connected and feature_row is not None and data.get("log_observation", True):
        logged_observation = log_live_hardware_observation(
            station_id=station_id,
            queue_count=queue_count,
            occupied_bays=occ_bays,
            available_bays=avail_bays,
            bay1_status=str(feature_row["bay1_status"]),
            bay2_status=str(feature_row["bay2_status"]),
            bay1_distance_cm=feature_row.get("bay1_distance_cm"),
            bay2_distance_cm=feature_row.get("bay2_distance_cm"),
            entry_count=sensor_payload.get("entry"),
            exit_count=sensor_payload.get("exit"),
            mm2_wait_minutes=combined["mm2_wait_minutes"],
            ml_wait_minutes=combined["ml_wait_minutes"],
            final_wait_minutes=combined["final_wait_minutes"],
            iot_connected=True,
        )

    final_val = combined["final_wait_minutes"]
    resp = make_response(jsonify({
        **combined,
        "sensor_stale": sensor_stale,
        "sensor_age_seconds": sensor_age_seconds,
        "waitLabel": format_duration(round(final_val)) if final_val is not None else "--",
        "mm2Label": format_duration(round(combined["mm2_wait_minutes"]))
        if combined["mm2_wait_minutes"] is not None
        else "--",
        "mlLabel": format_duration(round(combined["ml_wait_minutes"]))
        if combined["ml_wait_minutes"] is not None
        else "--",
        "is_synthetic_model": True,
        "mm2_details": mm2_station_res,
        "rate_sources": {
            "arrival_rate_source": arrival_rate_source,
            "service_rate_source": service_rate_source,
            "arrival_rate_per_hour": round(mm2_arrival_rate, 4),
            "service_rate_per_bay_hour": round(mm2_service_rate, 4),
        },
        "feature_metadata": feature_meta,
        "logged_observation": logged_observation,
    }))
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


@app.route("/api/history/session", methods=["POST"])
def api_history_session():
    """Record genuine charging session start/completion timestamps for live analytics."""
    data = request.get_json(silent=True) or {}
    session_key = str(data.get("session_key") or "").strip()
    if not session_key:
        return jsonify({"error": "session_key is required"}), 400

    station_id = str(data.get("station_id") or "station_01").strip() or "station_01"
    bay_raw = data.get("bay_number")
    bay_number = int(bay_raw) if bay_raw is not None else None
    user_uid = data.get("user_uid")
    started_at_ms = int(data["started_at_ms"]) if data.get("started_at_ms") is not None else None
    ended_at_ms = int(data["ended_at_ms"]) if data.get("ended_at_ms") is not None else None
    status = str(data.get("status") or "ACTIVE").upper()

    duration = log_charging_session_event(
        session_key=session_key,
        station_id=station_id,
        bay_number=bay_number,
        user_uid=user_uid,
        started_at_ms=started_at_ms,
        ended_at_ms=ended_at_ms,
        status=status,
    )
    return jsonify({
        "status": "ok",
        "record_type": "LIVE_SESSION",
        "session_key": session_key,
        "duration_minutes": duration,
    })


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
