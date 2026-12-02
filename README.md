# EV Smart Charging Queue Management System

User-facing web application for checking EV charging bay availability, queue length, and M/M/4 estimated waiting times.

## Project Structure

- `app.py` — Python Flask backend & REST API
- `queue_model.py` — M/M/4 queueing model calculations (Erlang-C, 4 charging bays)
- `sample_data.py` — Initial sample stations, bays, queue entries, and demo user
- `database/schema.sql` — PostgreSQL schema (`stations`, `charging_bays`, `sensor_logs`, `queue_snapshots`, `users`)
- `database/db.py` — Optional PostgreSQL helper (falls back to sample data if not configured)
- `templates/index.html` — Single-page frontend UI
- `static/css/styles.css` — Responsive light + EV green theme
- `static/js/sample_data.js` — Frontend sample dataset
- `static/js/queue_model.js` — Client-side M/M/4 calculator
- `static/js/api.js` — Backend API client
- `static/js/app.js` — UI interactions, bay modal, interactive map, auth & profile

---

## How to Run in VS Code (Beginner Guide)

1. Open the `ev-smart-charging` folder in **VS Code** (`File -> Open Folder...`).
2. Open the VS Code terminal (`Ctrl + ~` or `Terminal -> New Terminal`).
3. Install Flask (if not already installed):
   ```powershell
   python -m pip install flask
   ```
4. Start the Flask app:
   ```powershell
   python app.py
   ```
5. Open your browser and go to:
   **http://127.0.0.1:5000**

Demo Login Account:
- **Email:** `aarav@evuser.com`
- **Password:** `ev123456`

---

## Connecting NodeMCU + IR Sensors Later

Your NodeMCU (ESP8266) should send an HTTP `POST` request to:
`http://<YOUR-PC-LOCAL-IP>:5000/api/iot/sensor`

Example JSON body when a vehicle enters Bay 2:
```json
{
  "station_id": "stn-1",
  "bay_id": 2,
  "ir_detected": true,
  "device_id": "nodemcu-01"
}
```
When the vehicle exits Bay 2, send `"ir_detected": false`.
(Note: change `app.run(host="127.0.0.1", ...)` in `app.py` to `host="0.0.0.0"` when your NodeMCU connects over Wi-Fi.)

---

## Connecting PostgreSQL Afterward

1. Install PostgreSQL and create a database:
   ```sql
   CREATE DATABASE ev_charging_db;
   ```
2. Run the schema file:
   ```powershell
   psql -U postgres -d ev_charging_db -f database/schema.sql
   ```
3. Install the PostgreSQL driver:
   ```powershell
   python -m pip install psycopg2-binary
   ```
4. Set the `DATABASE_URL` environment variable before starting Flask:
   ```powershell
   $env:DATABASE_URL = "postgresql://postgres:YOUR_PASSWORD@localhost:5432/ev_charging_db"
   python app.py
   ```
