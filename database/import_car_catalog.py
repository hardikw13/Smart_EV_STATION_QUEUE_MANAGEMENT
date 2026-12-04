"""
database/import_car_catalog.py
---------------------------------------------------------
Imports car_catalog.csv into the local SQLite database
(database/car_catalog.db).

Safe to run multiple times (idempotent upsert on car_id).
"""

import csv
import math
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from database.db import SQLITE_DB_PATH, get_sqlite_connection, init_car_catalog_db

CSV_FILE = PROJECT_ROOT / "car_catalog.csv"


def parse_optional_float(raw_value, field_name: str, row_num: int):
    """Parse an optional float field from CSV, returning None if empty or invalid."""
    text = (raw_value or "").strip()
    if not text:
        return None
    try:
        value = float(text)
        if not math.isfinite(value):
            print(f"Warning (row {row_num}): Non-finite value for {field_name}; storing NULL.")
            return None
        return value
    except ValueError:
        print(f"Warning (row {row_num}): Invalid number '{text}' for {field_name}; storing NULL.")
        return None


def import_car_catalog():
    if not CSV_FILE.exists():
        print(f"CSV file not found: {CSV_FILE}")
        return {"inserted": 0, "updated": 0, "skipped": 0, "total": 0}

    conn = get_sqlite_connection(create_if_missing=True)
    inserted = 0
    updated = 0
    skipped = 0

    try:
        init_car_catalog_db(conn)
        existing_ids = {
            row["car_id"] for row in conn.execute("SELECT car_id FROM car_models;").fetchall()
        }

        with open(CSV_FILE, newline="", encoding="utf-8-sig") as file:
            reader = csv.DictReader(file)

            with conn:
                for row_num, row in enumerate(reader, start=2):
                    raw_id = (row.get("car_id") or "").strip()
                    make = (row.get("make") or "").strip()
                    model = (row.get("model") or "").strip()
                    variant = (row.get("variant") or "").strip() or None

                    try:
                        car_id = int(raw_id)
                    except ValueError:
                        print(f"Skipping row {row_num}: invalid or missing car_id '{raw_id}'.")
                        skipped += 1
                        continue

                    if not make or not model:
                        print(f"Skipping row {row_num} (car_id={car_id}): missing make or model.")
                        skipped += 1
                        continue

                    battery_kwh = parse_optional_float(
                        row.get("battery_capacity_kWh"), "battery_capacity_kWh", row_num
                    )
                    energy_kwh_per_km = parse_optional_float(
                        row.get("typical_energy_consumption_kWh_per_km"),
                        "typical_energy_consumption_kWh_per_km",
                        row_num,
                    )
                    range_km = parse_optional_float(
                        row.get("typical_real_world_range_km"),
                        "typical_real_world_range_km",
                        row_num,
                    )

                    conn.execute(
                        """
                        INSERT INTO car_models (
                            car_id,
                            make,
                            model,
                            variant,
                            battery_capacity_kwh,
                            energy_consumption_kwh_per_km,
                            real_world_range_km
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(car_id) DO UPDATE SET
                            make = excluded.make,
                            model = excluded.model,
                            variant = excluded.variant,
                            battery_capacity_kwh = excluded.battery_capacity_kwh,
                            energy_consumption_kwh_per_km = excluded.energy_consumption_kwh_per_km,
                            real_world_range_km = excluded.real_world_range_km;
                        """,
                        (
                            car_id,
                            make,
                            model,
                            variant,
                            battery_kwh,
                            energy_kwh_per_km,
                            range_km,
                        ),
                    )

                    if car_id in existing_ids:
                        updated += 1
                    else:
                        existing_ids.add(car_id)
                        inserted += 1

        total = conn.execute("SELECT COUNT(*) FROM car_models;").fetchone()[0]
        print(
            f"Car catalog imported into {SQLITE_DB_PATH}: "
            f"{inserted} inserted, {updated} updated, {skipped} skipped (total in DB: {total})."
        )
        return {"inserted": inserted, "updated": updated, "skipped": skipped, "total": total}

    except Exception as error:
        print("Import failed:", error)
        raise

    finally:
        conn.close()


if __name__ == "__main__":
    import_car_catalog()
