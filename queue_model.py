"""
queue_model.py
---------------------------------------------------------
M/M/4 Queueing Model Calculator (4 Charging Bays = 4 Servers).

Uses the Erlang-C multi-server queueing equations:
  - arrival_rate (lambda): vehicles arriving per hour
  - service_rate (mu):     vehicles served per hour per bay
  - c = 4:                 number of charging bays
  - rho:                   utilization = lambda / (c * mu)

Keep this file separate so the mathematical model can be tuned
or calibrated later with real NodeMCU sensor logs.
"""

import math

SERVERS = 4  # 4 charging bays


def calculate_mm4(arrival_rate: float, service_rate: float, observed_queue_count: int = 0) -> dict:
    """Compute M/M/4 queue metrics using Erlang-C."""
    c = SERVERS
    lam = max(0.01, float(arrival_rate or 0.01))
    mu = max(0.01, float(service_rate or 0.01))
    traffic_intensity = lam / mu
    rho = lam / (c * mu)

    if rho >= 1.0:
        fallback_wait = round(((observed_queue_count + 1) / (c * mu)) * 60)
        wait_min = max(15, fallback_wait)
        return {
            "servers": c,
            "arrivalRate": lam,
            "serviceRate": mu,
            "utilization": round(rho, 2),
            "isStable": False,
            "probWait": 100,
            "lq": observed_queue_count,
            "wqMinutes": wait_min,
            "totalTimeMinutes": wait_min + round(60 / mu),
        }

    sum_terms = sum((traffic_intensity ** n) / math.factorial(n) for n in range(c))
    last_term = ((traffic_intensity ** c) / math.factorial(c)) * (1.0 / (1.0 - rho))
    p0 = 1.0 / (sum_terms + last_term)

    prob_wait = (((traffic_intensity ** c) / math.factorial(c)) * (1.0 / (1.0 - rho))) * p0
    lq = prob_wait * (rho / (1.0 - rho))
    wq_minutes = (lq / lam) * 60.0
    total_time_minutes = wq_minutes + (60.0 / mu)

    return {
        "servers": c,
        "arrivalRate": lam,
        "serviceRate": mu,
        "utilization": round(rho, 2),
        "isStable": True,
        "probWait": round(prob_wait * 100),
        "lq": round(lq, 2),
        "wqMinutes": round(wq_minutes),
        "totalTimeMinutes": round(total_time_minutes),
    }
