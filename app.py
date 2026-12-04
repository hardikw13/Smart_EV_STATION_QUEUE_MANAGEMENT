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
from flask import Flask, jsonify, render_template, request

from database.db import get_sqlite_connection
from queue_model import estimate_wait_time
from sample_data import get_initial_stations, get_initial_users

app = Flask(__name__, template_folder="templates", static_folder="static")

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
    return jsonify({
        "meta": APP_META,
        "stations": [enrich_station(s) for s in STATIONS],
    })


@app.route("/api/stations", methods=["GET"])
def api_stations():
    return jsonify({"stations": [enrich_station(s) for s in STATIONS]})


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


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
