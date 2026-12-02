"""
database/db.py
---------------------------------------------------------
Optional PostgreSQL connection helper.

How it works:
  - Checks for DATABASE_URL in environment variables.
  - Only connects if psycopg2 is installed and PostgreSQL is reachable.
  - Otherwise, cleanly reports db_connected=False so the Flask app
    runs immediately using clearly marked sample data.
"""

import os


def get_db_connection():
    """Return an active psycopg2 connection, or None if not configured."""
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        return None

    try:
        import psycopg2  # type: ignore

        conn = psycopg2.connect(database_url, connect_timeout=3)
        return conn
    except Exception:
        return None


def check_db_status() -> bool:
    """Return True only when PostgreSQL is genuinely connected."""
    conn = get_db_connection()
    if conn is None:
        return False
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT 1;")
        conn.close()
        return True
    except Exception:
        try:
            conn.close()
        except Exception:
            pass
        return False


def log_sensor_event_if_connected(station_id: str, bay_id: int, device_id: str, occupied: bool):
    """Persist a NodeMCU sensor event and bay update when PostgreSQL is active."""
    conn = get_db_connection()
    if conn is None:
        return False

    try:
        event_type = "entry" if occupied else "exit"
        status_label = "Occupied" if occupied else "Available"
        ir_label = "Vehicle Detected (NodeMCU)" if occupied else "Clear (NodeMCU)"

        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO sensor_logs (station_id, bay_number, device_id, ir_detected, event_type)
                    VALUES (%s, %s, %s, %s, %s);
                    """,
                    (station_id, bay_id, device_id, occupied, event_type),
                )
                cur.execute(
                    """
                    UPDATE charging_bays
                    SET status = %s, ir_sensor_state = %s, updated_at = CURRENT_TIMESTAMP
                    WHERE station_id = %s AND bay_number = %s;
                    """,
                    (status_label, ir_label, station_id, bay_id),
                )
        conn.close()
        return True
    except Exception:
        try:
            conn.close()
        except Exception:
            pass
        return False


def log_mm4_snapshot_if_connected(station_id: str, queue_len: int, mm4: dict):
    """Persist an M/M/4 queueing calculation snapshot when PostgreSQL is active."""
    conn = get_db_connection()
    if conn is None:
        return False

    try:
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO queue_snapshots (
                        station_id, vehicles_waiting, arrival_rate, service_rate,
                        utilization, prob_wait_pct, expected_queue_length, est_wait_minutes
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s);
                    """,
                    (
                        station_id,
                        queue_len,
                        mm4["arrivalRate"],
                        mm4["serviceRate"],
                        mm4["utilization"],
                        mm4["probWait"],
                        mm4["lq"],
                        mm4["wqMinutes"],
                    ),
                )
        conn.close()
        return True
    except Exception:
        try:
            conn.close()
        except Exception:
            pass
        return False
