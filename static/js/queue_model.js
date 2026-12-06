/**
 * queue_model.js
 * ---------------------------------------------------------
 * M/M/2 Queueing Model & Charging Duration Calculator (2 Charging Bays).
 *
 * Prototype Hardware Configuration Note:
 *   - Actual AC / DC charger power values are NOT defined in the hardware
 *     configuration yet, and car_catalog.csv does not include vehicle-specific
 *     maximum charging power.
 *   - Set CHARGER_POWER_CONFIG.AC / .DC (in kW) below to your actual station
 *     charger power once confirmed. Leave as `null` to require user input
 *     without silently assuming an arbitrary power value.
 */

window.QueueModel = (function () {
  const SERVERS = 2; // Physical prototype currently has 2 charging bays

  // Configurable station charger power (kW) per type.
  // Update these values to match your actual hardware ratings.
  const CHARGER_POWER_CONFIG = {
    AC: null, // e.g., set to actual AC kW once confirmed
    DC: null  // e.g., set to actual DC kW once confirmed
  };

  function factorial(n) {
    let result = 1;
    for (let i = 2; i <= n; i++) {
      result *= i;
    }
    return result;
  }

  /**
   * Format minutes into hours and minutes (e.g., "1 hr 25 min", "45 min").
   * @param {number} totalMinutes
   * @returns {string}
   */
  function formatDuration(totalMinutes) {
    const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hours === 0) return `${rem} min`;
    if (rem === 0) return `${hours} hr`;
    return `${hours} hr ${rem} min`;
  }

  /**
   * Derive M/M/2 service rate (vehicles served per bay per hour) from
   * average charging duration in hours.
   *
   * Assumption: Uses the selected vehicle's estimated charging duration as the
   * representative average session duration across bays.
   *
   * @param {number} chargingHours
   * @returns {number} vehicles served per bay per hour
   */
  function deriveServiceRate(chargingHours) {
    const hours = Number(chargingHours);
    if (!Number.isFinite(hours) || hours <= 0) {
      throw new Error("Charging duration must be positive to derive service rate.");
    }
    return 1 / hours;
  }

  /**
   * Calculate estimated charging energy and charging duration.
   *
   * @param {Object} params
   * @param {number} params.batteryCapacityKwh
   * @param {number} params.currentSoc
   * @param {number} params.targetSoc
   * @param {number} params.chargerPowerKw
   * @param {number|null} [params.vehicleMaxPowerKw]
   */
  function estimateChargingDuration({
    batteryCapacityKwh,
    currentSoc,
    targetSoc,
    chargerPowerKw,
    vehicleMaxPowerKw = null
  }) {
    const cap = Number(batteryCapacityKwh);
    const socNow = Number(currentSoc);
    const socTarget = Number(targetSoc);
    const chargerKw = Number(chargerPowerKw);
    const vehicleMaxKw = vehicleMaxPowerKw != null ? Number(vehicleMaxPowerKw) : null;

    if (!Number.isFinite(cap) || cap <= 0) {
      throw new Error("Battery capacity must be a positive number (kWh).");
    }
    if (!Number.isFinite(socNow) || socNow < 0 || socNow > 100) {
      throw new Error("Current battery percentage (SOC) must be between 0 and 100.");
    }
    if (!Number.isFinite(socTarget) || socTarget < 0 || socTarget > 100) {
      throw new Error("Target battery percentage (SOC) must be between 0 and 100.");
    }
    if (socTarget <= socNow) {
      throw new Error("Target SOC must be greater than current SOC.");
    }
    if (!Number.isFinite(chargerKw) || chargerKw <= 0) {
      throw new Error("Charger power must be a positive number (kW).");
    }

    const hasVehicleLimit = Number.isFinite(vehicleMaxKw) && vehicleMaxKw > 0;
    const effectivePowerKw = hasVehicleLimit ? Math.min(chargerKw, vehicleMaxKw) : chargerKw;

    const chargingEnergyKwh = (cap * (socTarget - socNow)) / 100;
    const chargingHours = chargingEnergyKwh / effectivePowerKw;
    const chargingMinutes = Math.max(1, Math.round(chargingHours * 60));

    return {
      chargingEnergyKwh: Number(chargingEnergyKwh.toFixed(2)),
      effectivePowerKw: Number(effectivePowerKw.toFixed(2)),
      chargingHours,
      chargingMinutes,
      durationLabel: formatDuration(chargingMinutes),
      isApproximate: !hasVehicleLimit,
      derivedServiceRate: deriveServiceRate(chargingHours)
    };
  }

  /**
   * Existing M/M/2 waiting-time estimate (before charging starts).
   * Preserves the 2-server queueing model without adding charging duration.
   *
   * @param {Object} params
   * @param {number} params.availableBays - Currently available bays (0..2)
   * @param {number} params.queueCount    - Sensor-detected vehicles waiting
   * @param {number} [params.arrivalRate] - Vehicles arriving per hour (default 3.0)
   * @param {number} [params.serviceRate] - Vehicles served per bay per hour (default 2.0)
   * @returns {{ servers: number, waitMinutes: number, waitLabel: string }}
   */
  function estimateWaitTime({
    availableBays = 0,
    queueCount = 0,
    arrivalRate = 2.0,
    serviceRate = 60 / 34
  } = {}) {
    const c = SERVERS;
    const avail = Math.max(0, Math.min(c, Number(availableBays) || 0));
    const queued = Math.max(0, Number(queueCount) || 0);
    const lam = Math.max(0, Number(arrivalRate) || 0);
    const mu = Math.max(0.01, Number(serviceRate) || 0.01);

    const trafficIntensity = lam / mu;
    const rho = lam / (c * mu);
    const avgServiceMinutes = 60 / mu;
    const isStable = lam < c * mu;

    if (avail > queued) {
      return {
        servers: c,
        arrivalRate: Number(lam.toFixed(4)),
        serviceRate: Number(mu.toFixed(4)),
        utilization: Number(rho.toFixed(4)),
        isStable,
        wqMinutes: 0,
        totalSystemMinutes: Number(avgServiceMinutes.toFixed(2)),
        waitMinutes: 0,
        waitLabel: "No wait"
      };
    }

    const vehiclesNeedingTurn = queued - avail + 1;
    const backlogWaitMin = (vehiclesNeedingTurn / (c * mu)) * 60;

    if (lam === 0) {
      const waitMinutes = Number(backlogWaitMin.toFixed(2));
      return {
        servers: c,
        arrivalRate: 0,
        serviceRate: Number(mu.toFixed(4)),
        utilization: 0,
        isStable: true,
        wqMinutes: 0,
        totalSystemMinutes: Number((waitMinutes + avgServiceMinutes).toFixed(2)),
        waitMinutes,
        waitLabel: waitMinutes > 0 ? `Approx. ${Math.round(waitMinutes)} min` : "No wait"
      };
    }

    if (!isStable) {
      const waitMinutes = Number(backlogWaitMin.toFixed(2));
      return {
        servers: c,
        arrivalRate: Number(lam.toFixed(4)),
        serviceRate: Number(mu.toFixed(4)),
        utilization: Number(rho.toFixed(4)),
        isStable: false,
        wqMinutes: waitMinutes,
        totalSystemMinutes: Number((waitMinutes + avgServiceMinutes).toFixed(2)),
        waitMinutes,
        waitLabel: `Approx. ${Math.round(waitMinutes)} min`
      };
    }

    let sumTerms = 0;
    for (let n = 0; n < c; n++) {
      sumTerms += Math.pow(trafficIntensity, n) / factorial(n);
    }
    const cTerm = (Math.pow(trafficIntensity, c) / factorial(c)) * (1 / (1 - rho));
    const p0 = 1 / (sumTerms + cTerm);
    const lq = (p0 * Math.pow(trafficIntensity, c) * rho) / (factorial(c) * Math.pow(1 - rho, 2));
    const wqMinutes = (lq / lam) * 60;

    const waitMinutes = Number(Math.max(wqMinutes, backlogWaitMin).toFixed(2));
    return {
      servers: c,
      arrivalRate: Number(lam.toFixed(4)),
      serviceRate: Number(mu.toFixed(4)),
      utilization: Number(rho.toFixed(4)),
      isStable: true,
      wqMinutes: Number(wqMinutes.toFixed(2)),
      totalSystemMinutes: Number((waitMinutes + avgServiceMinutes).toFixed(2)),
      waitMinutes,
      waitLabel: waitMinutes >= 1 ? `Approx. ${Math.round(waitMinutes)} min` : "Under 1 min"
    };
  }

  /**
   * Estimate personal waiting time for a logged-in user at a specific queue
   * position in the shared 2-bay M/M/2 queue.
   * Mirrors queue_model.py::estimate_personal_wait_time().
   */
  function estimatePersonalWaitTime({
    vehiclesAhead = 0,
    availableBays = 0,
    occupiedBays = null,
    arrivalRate = 3.0,
    serviceRate = 2.0,
    avgServiceMinutes = null
  } = {}) {
    const c = SERVERS;
    const avail = Math.max(0, Math.min(c, Number(availableBays) || 0));
    const occ =
      occupiedBays != null ? Math.max(0, Number(occupiedBays) || 0) : Math.max(0, c - avail);
    const ahead = Math.max(0, Number(vehiclesAhead) || 0);
    const lam = Math.max(0.01, Number(arrivalRate) || 0.01);
    const mu =
      avgServiceMinutes != null && Number(avgServiceMinutes) > 0
        ? 60 / Number(avgServiceMinutes)
        : Math.max(0.01, Number(serviceRate) || 0.01);

    const rho = lam / (c * mu);

    if (ahead < avail) {
      return {
        servers: c,
        vehiclesAhead: ahead,
        availableBays: avail,
        occupiedBays: occ,
        arrivalRate: Number(lam.toFixed(3)),
        serviceRate: Number(mu.toFixed(3)),
        utilization: Number(rho.toFixed(3)),
        waitMinutes: 0,
        waitLabel: "No wait"
      };
    }

    const remainingAhead = ahead - avail;
    const activeBays = Math.min(c, Math.max(1, occ + avail));
    const waitMinutes = Math.max(1, Math.round(((remainingAhead + 1) / (activeBays * mu)) * 60));

    return {
      servers: c,
      vehiclesAhead: ahead,
      availableBays: avail,
      occupiedBays: occ,
      arrivalRate: Number(lam.toFixed(3)),
      serviceRate: Number(mu.toFixed(3)),
      utilization: Number(rho.toFixed(3)),
      waitMinutes,
      waitLabel: `Approx. ${formatDuration(waitMinutes)}`
    };
  }

  /**
   * Combine M/M/2 queue wait time and charging duration into separate
   * dashboard metrics + total time = wait + charging.
   */
  function estimateSessionTimes({
    availableBays = 0,
    queueCount = 0,
    arrivalRate = 3.0,
    stationServiceRate = 2.0,
    chargingEstimate = null
  }) {
    const effectiveServiceRate =
      chargingEstimate && chargingEstimate.derivedServiceRate
        ? chargingEstimate.derivedServiceRate
        : stationServiceRate;

    const waitInfo = estimateWaitTime({
      availableBays,
      queueCount,
      arrivalRate,
      serviceRate: effectiveServiceRate
    });

    const chargingMinutes = chargingEstimate ? chargingEstimate.chargingMinutes : 0;
    const totalMinutes = waitInfo.waitMinutes + chargingMinutes;

    return {
      waitingMinutes: waitInfo.waitMinutes,
      waitingLabel: waitInfo.waitLabel,
      chargingMinutes,
      chargingLabel: chargingEstimate ? chargingEstimate.durationLabel : "--",
      totalMinutes,
      totalLabel: chargingEstimate ? formatDuration(totalMinutes) : waitInfo.waitLabel,
      serviceRate: Number(Number(effectiveServiceRate).toFixed(3)),
      usedDerivedServiceRate: Boolean(chargingEstimate && chargingEstimate.derivedServiceRate)
    };
  }

  return {
    SERVERS,
    CHARGER_POWER_CONFIG,
    formatDuration,
    deriveServiceRate,
    estimateChargingDuration,
    estimateWaitTime,
    estimatePersonalWaitTime,
    estimateSessionTimes
  };
})();
