"""
database/db.py
---------------------------------------------------------
Database connection helpers for VoltQueue:
  1. Local SQLite helper (sqlite3) for the car catalog (database/car_catalog.db).
  2. Optional PostgreSQL helper (preserved for legacy/optional use).
"""

import os
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

SQLITE_DB_PATH = Path(__file__).resolve().parent / "car_catalog.db"
LIVE_HISTORY_DB_PATH = Path(__file__).resolve().parent / "live_history.db"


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


def _ensure_live_history_schema(conn: sqlite3.Connection):
    """Initialize SQLite tables for live hardware and charging session history."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS hardware_observations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recorded_at TEXT NOT NULL,
            recorded_epoch INTEGER NOT NULL,
            station_id TEXT NOT NULL,
            queue_count INTEGER NOT NULL,
            occupied_bays INTEGER NOT NULL,
            available_bays INTEGER NOT NULL,
            bay1_status TEXT NOT NULL,
            bay2_status TEXT NOT NULL,
            bay1_distance_cm REAL,
            bay2_distance_cm REAL,
            entry_count INTEGER,
            exit_count INTEGER,
            mm2_wait_minutes REAL,
            ml_wait_minutes REAL,
            final_wait_minutes REAL,
            record_type TEXT NOT NULL DEFAULT 'LIVE_HARDWARE'
        );
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_hw_obs_station_epoch
        ON hardware_observations (station_id, recorded_epoch DESC);
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS charging_session_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_key TEXT NOT NULL UNIQUE,
            station_id TEXT NOT NULL,
            bay_number INTEGER,
            user_uid TEXT,
            started_at_ms INTEGER,
            ended_at_ms INTEGER,
            duration_minutes REAL,
            status TEXT NOT NULL,
            record_type TEXT NOT NULL DEFAULT 'LIVE_SESSION',
            updated_at TEXT NOT NULL
        );
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_sessions_station_status
        ON charging_session_logs (station_id, status, id DESC);
        """
    )
    conn.commit()


def get_live_history_connection(create_if_missing: bool = True) -> Optional[sqlite3.Connection]:
    """Return a sqlite3 connection to database/live_history.db with schema ensured."""
    if not create_if_missing and not LIVE_HISTORY_DB_PATH.exists():
        return None

    LIVE_HISTORY_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(LIVE_HISTORY_DB_PATH))
    conn.row_factory = sqlite3.Row
    _ensure_live_history_schema(conn)
    return conn


def log_live_hardware_observation(
    *,
    station_id: str,
    queue_count: int,
    occupied_bays: int,
    available_bays: int,
    bay1_status: str,
    bay2_status: str,
    bay1_distance_cm: Optional[float] = None,
    bay2_distance_cm: Optional[float] = None,
    entry_count: Optional[int] = None,
    exit_count: Optional[int] = None,
    mm2_wait_minutes: Optional[float] = None,
    ml_wait_minutes: Optional[float] = None,
    final_wait_minutes: Optional[float] = None,
    iot_connected: bool = False,
) -> bool:
    """
    Persist a genuine LIVE_HARDWARE observation from Firebase/ESP32 sensors.
    Never logs disconnected/demo ticks as live hardware records.
    """
    if not iot_connected:
        return False

    conn = get_live_history_connection(create_if_missing=True)
    if conn is None:
        return False

    now_epoch = int(time.time())
    now_iso = datetime.now().isoformat(timespec="seconds")
    try:
        last_row = conn.execute(
            """
            SELECT recorded_epoch, queue_count, bay1_status, bay2_status, entry_count, exit_count
            FROM hardware_observations
            WHERE station_id = ? AND record_type = 'LIVE_HARDWARE'
            ORDER BY id DESC
            LIMIT 1;
            """,
            (station_id,),
        ).fetchone()

        if last_row is not None:
            same_state = (
                int(last_row["queue_count"]) == int(queue_count)
                and str(last_row["bay1_status"]) == str(bay1_status)
                and str(last_row["bay2_status"]) == str(bay2_status)
                and last_row["entry_count"] == entry_count
                and last_row["exit_count"] == exit_count
            )
            if same_state and (now_epoch - int(last_row["recorded_epoch"])) < 15:
                return False

        conn.execute(
            """
            INSERT INTO hardware_observations (
                recorded_at, recorded_epoch, station_id, queue_count,
                occupied_bays, available_bays, bay1_status, bay2_status,
                bay1_distance_cm, bay2_distance_cm, entry_count, exit_count,
                mm2_wait_minutes, ml_wait_minutes, final_wait_minutes, record_type
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LIVE_HARDWARE');
            """,
            (
                now_iso,
                now_epoch,
                station_id,
                int(queue_count),
                int(occupied_bays),
                int(available_bays),
                str(bay1_status),
                str(bay2_status),
                float(bay1_distance_cm) if bay1_distance_cm is not None else None,
                float(bay2_distance_cm) if bay2_distance_cm is not None else None,
                int(entry_count) if entry_count is not None else None,
                int(exit_count) if exit_count is not None else None,
                float(mm2_wait_minutes) if mm2_wait_minutes is not None else None,
                float(ml_wait_minutes) if ml_wait_minutes is not None else None,
                float(final_wait_minutes) if final_wait_minutes is not None else None,
            ),
        )
        conn.commit()
        return True
    except Exception:
        return False
    finally:
        conn.close()


def get_live_rolling_arrival_rate(
    station_id: str = "station_01",
    window_minutes: int = 60,
) -> Optional[float]:
    """
    Derive rolling 60-min arrival rate (vehicles/hour) strictly from recorded LIVE_HARDWARE
    observations: lambda = valid_vehicle_arrivals / observation_hours.
    Returns None unless recorded readings span >= 5 minutes.
    """
    conn = get_live_history_connection(create_if_missing=False)
    if conn is None:
        return None

    cutoff = int(time.time()) - int(window_minutes) * 60
    try:
        rows = conn.execute(
            """
            SELECT recorded_epoch, entry_count
            FROM hardware_observations
            WHERE station_id = ?
              AND record_type = 'LIVE_HARDWARE'
              AND recorded_epoch >= ?
              AND entry_count IS NOT NULL
            ORDER BY recorded_epoch ASC, id ASC;
            """,
            (station_id, cutoff),
        ).fetchall()

        if len(rows) < 2:
            return None

        elapsed_seconds = int(rows[-1]["recorded_epoch"]) - int(rows[0]["recorded_epoch"])
        if elapsed_seconds < 300:
            return None

        arrivals = 0
        prev_entry = int(rows[0]["entry_count"])
        for row in rows[1:]:
            curr_entry = int(row["entry_count"])
            if curr_entry >= prev_entry:
                arrivals += curr_entry - prev_entry
            else:
                arrivals += curr_entry
            prev_entry = curr_entry

        elapsed_hours = elapsed_seconds / 3600.0
        return round(arrivals / elapsed_hours, 4) if elapsed_hours > 0 else None
    except Exception:
        return None
    finally:
        conn.close()


def get_live_service_metrics(
    station_id: str = "station_01",
    window_minutes: int = 60,
    session_limit: int = 30,
) -> dict:
    """
    Gather historical arrival rate (lambda) and completed charging duration stats (mu).
    Explicitly flags when live records are insufficient so callers do not disguise defaults
    as real hardware measurements.
    """
    arr_rate = get_live_rolling_arrival_rate(station_id=station_id, window_minutes=window_minutes)
    avg_chg = get_recorded_avg_charging_minutes(station_id=station_id, limit=session_limit)
    service_rate = round(60.0 / avg_chg, 4) if avg_chg is not None and avg_chg > 0 else None
    return {
        "arrival_rate_per_hour": arr_rate,
        "arrival_rate_available": arr_rate is not None,
        "avg_charging_minutes": avg_chg,
        "service_rate_per_bay_hour": service_rate,
        "service_rate_available": service_rate is not None,
    }


def log_charging_session_event(
    *,
    session_key: str,
    station_id: str,
    bay_number: Optional[int],
    user_uid: Optional[str],
    started_at_ms: Optional[int],
    ended_at_ms: Optional[int] = None,
    status: str = "ACTIVE",
) -> Optional[float]:
    """
    Persist a genuine LIVE_SESSION start/completion event for future ML retraining.
    Returns duration_minutes when ended_at_ms and started_at_ms are both valid.
    """
    conn = get_live_history_connection(create_if_missing=True)
    if conn is None:
        return None

    duration_minutes: Optional[float] = None
    if started_at_ms is not None and ended_at_ms is not None and ended_at_ms >= started_at_ms:
        duration_minutes = round((int(ended_at_ms) - int(started_at_ms)) / 60000.0, 2)

    updated_at = datetime.now().isoformat(timespec="seconds")
    try:
        effective_start_ms = int(started_at_ms) if started_at_ms is not None else None
        if effective_start_ms is None and ended_at_ms is not None:
            existing_row = conn.execute(
                "SELECT started_at_ms FROM charging_session_logs WHERE session_key = ?;",
                (str(session_key),),
            ).fetchone()
            if existing_row is not None and existing_row["started_at_ms"] is not None:
                effective_start_ms = int(existing_row["started_at_ms"])

        if effective_start_ms is not None and ended_at_ms is not None and ended_at_ms >= effective_start_ms:
            duration_minutes = round((int(ended_at_ms) - effective_start_ms) / 60000.0, 2)

        conn.execute(
            """
            INSERT INTO charging_session_logs (
                session_key, station_id, bay_number, user_uid,
                started_at_ms, ended_at_ms, duration_minutes,
                status, record_type, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'LIVE_SESSION', ?)
            ON CONFLICT(session_key) DO UPDATE SET
                ended_at_ms = COALESCE(excluded.ended_at_ms, charging_session_logs.ended_at_ms),
                duration_minutes = COALESCE(excluded.duration_minutes, charging_session_logs.duration_minutes),
                status = excluded.status,
                updated_at = excluded.updated_at;
            """,
            (
                str(session_key),
                str(station_id),
                int(bay_number) if bay_number is not None else None,
                str(user_uid) if user_uid else None,
                int(started_at_ms) if started_at_ms is not None else None,
                int(ended_at_ms) if ended_at_ms is not None else None,
                duration_minutes,
                str(status).upper(),
                updated_at,
            ),
        )
        conn.commit()
        return duration_minutes
    except Exception:
        return None
    finally:
        conn.close()


def get_recorded_avg_charging_minutes(
    station_id: str = "station_01",
    limit: int = 30,
) -> Optional[float]:
    """
    Compute average charging duration from real completed LIVE_SESSION logs.
    Returns None when no completed real sessions have been recorded yet.
    """
    conn = get_live_history_connection(create_if_missing=False)
    if conn is None:
        return None

    try:
        row = conn.execute(
            """
            SELECT AVG(duration_minutes) AS avg_dur, COUNT(*) AS cnt
            FROM (
                SELECT duration_minutes
                FROM charging_session_logs
                WHERE station_id = ?
                  AND record_type = 'LIVE_SESSION'
                  AND status = 'COMPLETED'
                  AND duration_minutes IS NOT NULL
                  AND duration_minutes > 0
                ORDER BY id DESC
                LIMIT ?
            );
            """,
            (station_id, int(limit)),
        ).fetchone()
        if row is None or int(row["cnt"] or 0) == 0 or row["avg_dur"] is None:
            return None
        return round(float(row["avg_dur"]), 2)
    except Exception:
        return None
    finally:
        conn.close()
