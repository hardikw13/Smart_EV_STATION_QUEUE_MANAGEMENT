"""
queue_model.py
---------------------------------------------------------
Queue waiting-time calculation module for VoltQueue (2 Charging Bays).

Keep this module separate from UI/API display code so it can be
updated or calibrated using the project's actual queueing model
and real NodeMCU sensor data.
"""

import math

SERVERS = 2  # Physical prototype currently has 2 charging bays

# Configurable prototype charger power (kW) per charger type.
# Leave None until actual AC / DC charger power values are confirmed for hardware.
CHARGER_POWER_CONFIG = {
    "AC": None,
    "DC": None,
}


def format_duration(total_minutes: int) -> str:
    """Format duration in hours and minutes for customer display."""
    mins = max(0, int(round(total_minutes)))
    hours, rem = divmod(mins, 60)
    if hours == 0:
        return f"{rem} min"
    if rem == 0:
        return f"{hours} hr"
    return f"{hours} hr {rem} min"


def derive_service_rate(charging_hours: float) -> float:
    """
    Convert average charging duration (hours) into M/M/2 service rate
    (vehicles served per bay per hour).
    Assumption: arriving vehicles share a similar average charging duration.
    """
    hours = float(charging_hours)
    if hours <= 0:
        raise ValueError("Charging duration must be positive to derive service rate.")
    return 1.0 / hours


def estimate_charging_duration(
    battery_capacity_kwh: float,
    current_soc: float,
    target_soc: float,
    charger_power_kw: float,
    vehicle_max_power_kw: float = None,
) -> dict:
    """Calculate charging energy (kWh) and estimated charging duration."""
    cap = float(battery_capacity_kwh)
    soc_now = float(current_soc)
    soc_target = float(target_soc)
    charger_kw = float(charger_power_kw)

    if cap <= 0:
        raise ValueError("Battery capacity must be positive.")
    if not (0 <= soc_now <= 100) or not (0 <= soc_target <= 100):
        raise ValueError("SOC values must be between 0 and 100.")
    if soc_target <= soc_now:
        raise ValueError("Target SOC must be greater than current SOC.")
    if charger_kw <= 0:
        raise ValueError("Charging power must be positive.")

    has_vehicle_limit = vehicle_max_power_kw is not None and float(vehicle_max_power_kw) > 0
    effective_kw = min(charger_kw, float(vehicle_max_power_kw)) if has_vehicle_limit else charger_kw

    energy_kwh = cap * (soc_target - soc_now) / 100.0
    charging_hours = energy_kwh / effective_kw
    charging_minutes = max(1, round(charging_hours * 60.0))

    return {
        "chargingEnergyKwh": round(energy_kwh, 2),
        "effectivePowerKw": round(effective_kw, 2),
        "chargingHours": charging_hours,
        "chargingMinutes": charging_minutes,
        "durationLabel": format_duration(charging_minutes),
        "isApproximate": not has_vehicle_limit,
        "derivedServiceRate": derive_service_rate(charging_hours),
    }


def estimate_wait_time(
    available_bays: int,
    queue_count: int = 0,
    arrival_rate: float = 3.0,
    service_rate: float = 2.0,
) -> dict:
    """
    Estimate waiting time (in minutes) for a 2-bay charging station.

    Args:
        available_bays: Number of currently available bays (0 to 2).
        queue_count:    Sensor-detected number of vehicles waiting.
        arrival_rate:   Estimated vehicle arrival rate (vehicles/hour).
        service_rate:   Estimated service rate per bay (vehicles/hour).
    """
    c = SERVERS
    avail = max(0, int(available_bays))
    queued = max(0, int(queue_count))
    lam = max(0.01, float(arrival_rate or 0.01))
    mu = max(0.01, float(service_rate or 0.01))

    if avail > 0 and queued == 0:
        return {
            "servers": c,
            "waitMinutes": 0,
            "waitLabel": "No wait",
        }

    # 2-server queueing baseline combined with observed sensor queue count
    traffic_intensity = lam / mu
    rho = lam / (c * mu)

    if rho >= 1.0:
        model_wait = round(((queued + 1) / (c * mu)) * 60)
    else:
        sum_terms = sum((traffic_intensity ** n) / math.factorial(n) for n in range(c))
        last_term = ((traffic_intensity ** c) / math.factorial(c)) * (1.0 / (1.0 - rho))
        p0 = 1.0 / (sum_terms + last_term)
        prob_wait = (((traffic_intensity ** c) / math.factorial(c)) * (1.0 / (1.0 - rho))) * p0
        lq = prob_wait * (rho / (1.0 - rho))
        model_wait = round((lq / lam) * 60.0)

    # Ensure estimate reflects the sensor-detected queue ahead of the driver
    ahead_count = queued + (1 if avail == 0 else 0)
    queue_based_wait = round((ahead_count / (c * mu)) * 60.0)
    wait_minutes = max(5, model_wait, queue_based_wait)

    return {
        "servers": c,
        "waitMinutes": wait_minutes,
        "waitLabel": f"Approx. {wait_minutes} min",
    }


def estimate_personal_wait_time(
    vehicles_ahead: int,
    available_bays: int,
    occupied_bays: int = None,
    arrival_rate: float = 3.0,
    service_rate: float = 2.0,
    avg_service_minutes: float = None,
) -> dict:
    """
    Estimate personal waiting time (in minutes) for an authenticated user
    at a specific position in the shared 2-bay M/M/2 queue.

    Depends ONLY on:
      - vehicles_ahead (never vehicles behind the user)
      - available_bays and occupied_bays (2-bay M/M/2 servers)
      - average charging service time / service_rate and arrival_rate
    """
    c = SERVERS
    avail = max(0, min(c, int(available_bays)))
    occ = max(0, int(occupied_bays)) if occupied_bays is not None else max(0, c - avail)
    ahead = max(0, int(vehicles_ahead))
    lam = max(0.01, float(arrival_rate or 0.01))
    if avg_service_minutes is not None and float(avg_service_minutes) > 0:
        mu = 60.0 / float(avg_service_minutes)
    else:
        mu = max(0.01, float(service_rate or 0.01))

    rho = lam / (c * mu)

    if ahead < avail:
        return {
            "servers": c,
            "vehiclesAhead": ahead,
            "availableBays": avail,
            "occupiedBays": occ,
            "arrivalRate": round(lam, 3),
            "serviceRate": round(mu, 3),
            "utilization": round(rho, 3),
            "waitMinutes": 0,
            "waitLabel": "No wait",
        }

    remaining_ahead = ahead - avail
    active_bays = min(c, max(1, occ + avail))
    wait_minutes = max(1, round(((remaining_ahead + 1) / (active_bays * mu)) * 60.0))

    return {
        "servers": c,
        "vehiclesAhead": ahead,
        "availableBays": avail,
        "occupiedBays": occ,
        "arrivalRate": round(lam, 3),
        "serviceRate": round(mu, 3),
        "utilization": round(rho, 3),
        "waitMinutes": wait_minutes,
        "waitLabel": f"Approx. {format_duration(wait_minutes)}",
    }
