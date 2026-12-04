"""
database/db.py
---------------------------------------------------------
Database connection helpers for VoltQueue:
  1. Local SQLite helper (sqlite3) for the car catalog (database/car_catalog.db).
  2. Optional PostgreSQL helper (preserved for legacy/optional use).
"""

import os
import sqlite3
from pathlib import Path

SQLITE_DB_PATH = Path(__file__).resolve().parent / "car_catalog.db"


def get_sqlite_connection(create_if_missing: bool = False):
    """Return a sqlite3 connection to database/car_catalog.db, or None if missing."""
    if not create_if_missing and not SQLITE_DB_PATH.exists():
        return None

    SQLITE_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(SQLITE_DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_car_catalog_db(conn: sqlite3.Connection):
    """Create the car_models table and search indexes in SQLite if not present."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS car_models (
            car_id INTEGER PRIMARY KEY,
            make TEXT NOT NULL,
            model TEXT NOT NULL,
            variant TEXT,
            battery_capacity_kwh REAL,
            energy_consumption_kwh_per_km REAL,
            real_world_range_km REAL
        );
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_car_models_search
        ON car_models (make, model);
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_car_models_variant
        ON car_models (variant);
        """
    )
    conn.commit()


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
