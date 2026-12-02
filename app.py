"""
app.py
---------------------------------------------------------
Main Python Flask server for the EV Smart Charging Queue
Management System (User-Facing Web App).

Features:
  - Serves HTML/CSS/Vanilla JS frontend
  - Provides station, bay, and queue state APIs
  - Computes M/M/4 queueing metrics via queue_model.py
  - Receives NodeMCU + IR sensor updates at POST /api/iot/sensor
  - Supports simple demo Login/Sign Up/Profile APIs
  - Falls back to sample_data.py when PostgreSQL is not configured
"""

from datetime import datetime
from flask import Flask, jsonify, render_template, request

from database.db import (
    check_db_status,
    log_mm4_snapshot_if_connected,
    log_sensor_event_if_connected,
)
from queue_model import calculate_mm4
from sample_data import get_initial_stations, get_initial_users

app = Flask(__name__, template_folder="templates", static_folder="static")

# In-memory state initialized from sample_data.py
STATIONS = get_initial_stations()
USERS = get_initial_users()

APP_META = {
    "dataSource": "sample",
    "iotConnected": False,
    "dbConnected": check_db_status(),
    "lastUpdated": datetime.now().strftime("%I:%M:%S %p"),
}

TICKET_COUNTER = 400


def find_station(station_id: str):
    return next((s for s in STATIONS if s["id"] == station_id), None)


def public_user(user_dict: dict) -> dict:
    return {k: v for k, v in user_dict.items() if k != "password"}


# ==================== FRONTEND ROUTE ====================
@app.route("/")
def index():
    return render_template("index.html")


# ==================== DASHBOARD & STATIONS API ====================
@app.route("/api/state", methods=["GET"])
def api_state():
    APP_META["dbConnected"] = check_db_status()
    return jsonify({"meta": APP_META, "stations": STATIONS})


@app.route("/api/stations", methods=["GET"])
def api_stations():
    return jsonify({"stations": STATIONS})


# ==================== QUEUE & M/M/4 MODEL API ====================
@app.route("/api/queue/calculate", methods=["POST"])
def api_queue_calculate():
    data = request.get_json(silent=True) or {}
    arrival_rate = data.get("arrival_rate", 6.0)
    service_rate = data.get("service_rate", 2.0)
    observed_queue = int(data.get("observed_queue_count", 0))

    result = calculate_mm4(arrival_rate, service_rate, observed_queue)
    return jsonify(result)


@app.route("/api/queue/join", methods=["POST"])
def api_queue_join():
    global TICKET_COUNTER
    data = request.get_json(silent=True) or {}
    station_id = data.get("station_id", "stn-1")
    vehicle = (data.get("vehicle") or "EV Hatchback").strip()
    driver = (data.get("driver") or "Guest Driver").strip()

    station = find_station(station_id)
    if not station:
        return jsonify({"error": "Station not found"}), 404

    TICKET_COUNTER += 1
    ticket = {
        "ticketId": f"Q-{TICKET_COUNTER}",
        "vehicle": vehicle,
        "driver": driver,
        "joinedAt": "Just now",
        "isUser": True,
    }
    station["queue"].append(ticket)
    APP_META["lastUpdated"] = datetime.now().strftime("%I:%M:%S %p")

    mm4 = calculate_mm4(station["arrivalRate"], station["serviceRate"], len(station["queue"]))
    log_mm4_snapshot_if_connected(station_id, len(station["queue"]), mm4)

    return jsonify({"message": "Added to charging queue", "ticket": ticket, "mm4": mm4})


@app.route("/api/queue/leave", methods=["POST"])
def api_queue_leave():
    data = request.get_json(silent=True) or {}
    station_id = data.get("station_id", "stn-1")
    ticket_id = data.get("ticket_id")

    station = find_station(station_id)
    if not station:
        return jsonify({"error": "Station not found"}), 404

    station["queue"] = [q for q in station["queue"] if q["ticketId"] != ticket_id]
    APP_META["lastUpdated"] = datetime.now().strftime("%I:%M:%S %p")
    return jsonify({"message": "Removed from queue"})


# ==================== IOT SENSOR ENDPOINT (NodeMCU + IR) ====================
@app.route("/api/iot/sensor", methods=["POST"])
def api_iot_sensor():
    """
    Endpoint for NodeMCU (ESP8266) + IR sensors.

    Expected JSON payload examples:
      {"station_id": "stn-1", "bay_id": 2, "ir_detected": true, "device_id": "nodemcu-01"}
    or:
      {"bay_id": 2, "event": "occupied"}  # "available" / "occupied"
    """
    data = request.get_json(silent=True) or {}
    station_id = data.get("station_id", "stn-1")
    bay_id = data.get("bay_id")
    device_id = data.get("device_id", "nodemcu-01")

    if bay_id is None:
        return jsonify({"error": "bay_id is required (1 to 4)"}), 400

    try:
        bay_id = int(bay_id)
    except ValueError:
        return jsonify({"error": "bay_id must be an integer (1 to 4)"}), 400

    station = find_station(station_id)
    if not station:
        return jsonify({"error": f"Station '{station_id}' not found"}), 404

    bay = next((b for b in station["bays"] if b["id"] == bay_id), None)
    if not bay:
        return jsonify({"error": f"Bay {bay_id} not found"}), 404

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
    bay["irSensorState"] = f"Vehicle Detected ({device_id})" if occupied else f"Clear ({device_id})"
    bay["vehicle"] = data.get("vehicle", "EV Detected via IR") if occupied else None
    bay["estRemainingMin"] = int(data.get("est_remaining_min", 20)) if occupied else 0

    APP_META["dataSource"] = "iot"
    APP_META["iotConnected"] = True
    APP_META["lastUpdated"] = datetime.now().strftime("%I:%M:%S %p")

    db_saved = log_sensor_event_if_connected(station_id, bay_id, device_id, occupied)
    APP_META["dbConnected"] = db_saved or check_db_status()

    mm4 = calculate_mm4(station["arrivalRate"], station["serviceRate"], len(station["queue"]))
    log_mm4_snapshot_if_connected(station_id, len(station["queue"]), mm4)

    return jsonify({
        "status": "ok",
        "station_id": station_id,
        "bay": bay,
        "db_saved": db_saved,
        "mm4": mm4,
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
    vehicle = (data.get("vehicle") or "Tata Nexon EV").strip()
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
        "batteryKwh": 40,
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
    user["batteryKwh"] = int(data.get("batteryKwh") or user["batteryKwh"])

    return jsonify({"user": public_user(user)})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
