# VoltQueue — EV Smart Charging Web App

Beginner-friendly EV charging web application for checking charging bay availability (2 bays: Bay 1 and Bay 2), sensor-detected queue count, estimated waiting time, and nearby demo stations.

## Project Structure

- `app.py` — Python Flask server & REST API
- `queue_model.py` — Separate waiting-time calculation module (2 charging bays)
- `sample_data.py` — Clearly labelled DEMO data used when live sensors/Firebase are not connected
- `templates/index.html` — Single-page frontend UI (Login / Sign Up / Guest, Dashboard, Nearby Stations, Profile)
- `static/css/styles.css` — Responsive white & EV green theme
- `static/js/firebase_service.js` — Sensor data & Firebase integration service (uses demo data until Firebase config is added)
- `static/js/queue_model.js` — Separate client-side wait-time calculator
- `static/js/sample_data.js` — Demo station & bay dataset
- `static/js/api.js` — Flask API client
- `static/js/app.js` — UI controller (navigation, dashboard, nearby map, geolocation prompt, auth/profile)

---

## How to Run in VS Code

1. Open the `ev-smart-charging` folder in **VS Code** (`File -> Open Folder...`).
2. Open the integrated terminal (`Ctrl + ~` or `Terminal -> New Terminal`).
3. Install Flask if it is not installed yet:
   ```powershell
   python -m pip install -r requirements.txt
   ```
4. Start the Flask app:
   ```powershell
   python app.py
   ```
5. Open **http://127.0.0.1:5000** in your browser.

Demo Login Account:
- **Email:** `aarav@evuser.com`
- **Password:** `ev123456`
- Or click **Explore as Guest** on the initial screen.

---

## Planned Firebase + NodeMCU Integration

Planned data flow: **NodeMCU Sensors → Firebase → `static/js/firebase_service.js` → VoltQueue UI**

- Until Firebase credentials are supplied in `static/js/firebase_service.js` (`FIREBASE_CONFIG`), the app runs in clearly labelled **DEMO DATA** mode.
- To test local NodeMCU sensor updates directly against Flask before connecting Firebase, send an HTTP `POST` request to `/api/iot/sensor`:
  ```json
  {
    "station_id": "stn-1",
    "bay_id": 1,
    "ir_detected": true,
    "queue_count": 2
  }
  ```
