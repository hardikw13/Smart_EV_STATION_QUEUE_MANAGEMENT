/**
 * queue_model.js
 * ---------------------------------------------------------
 * Queue waiting-time calculation module for VoltQueue (2 Charging Bays).
 *
 * Kept separate from UI display code so it can be updated or replaced
 * using our actual queueing model calibrated with NodeMCU sensor data.
 */

window.QueueModel = (function () {
  const SERVERS = 2; // Physical prototype currently has 2 charging bays

  function factorial(n) {
    let result = 1;
    for (let i = 2; i <= n; i++) {
      result *= i;
    }
    return result;
  }

  /**
   * Estimate waiting time in simple customer-friendly minutes.
   *
   * @param {Object} params
   * @param {number} params.availableBays - Currently available bays (0..2)
   * @param {number} params.queueCount    - Sensor-detected vehicles waiting
   * @param {number} [params.arrivalRate] - Vehicles arriving per hour
   * @param {number} [params.serviceRate] - Vehicles served per bay per hour
   * @returns {{ servers: number, waitMinutes: number, waitLabel: string }}
   */
  function estimateWaitTime({
    availableBays = 0,
    queueCount = 0,
    arrivalRate = 3.0,
    serviceRate = 2.0
  } = {}) {
    const c = SERVERS;
    const avail = Math.max(0, Number(availableBays) || 0);
    const queued = Math.max(0, Number(queueCount) || 0);
    const lam = Math.max(0.01, Number(arrivalRate) || 0.01);
    const mu = Math.max(0.01, Number(serviceRate) || 0.01);

    if (avail > 0 && queued === 0) {
      return {
        servers: c,
        waitMinutes: 0,
        waitLabel: "No wait"
      };
    }

    const trafficIntensity = lam / mu;
    const rho = lam / (c * mu);
    let modelWaitMin = 0;

    if (rho >= 1) {
      modelWaitMin = Math.round(((queued + 1) / (c * mu)) * 60);
    } else {
      let sumTerms = 0;
      for (let n = 0; n < c; n++) {
        sumTerms += Math.pow(trafficIntensity, n) / factorial(n);
      }
      const lastTerm = (Math.pow(trafficIntensity, c) / factorial(c)) * (1 / (1 - rho));
      const p0 = 1 / (sumTerms + lastTerm);
      const probWait = ((Math.pow(trafficIntensity, c) / factorial(c)) * (1 / (1 - rho))) * p0;
      const lq = probWait * (rho / (1 - rho));
      modelWaitMin = Math.round((lq / lam) * 60);
    }

    const aheadCount = queued + (avail === 0 ? 1 : 0);
    const queueBasedWaitMin = Math.round((aheadCount / (c * mu)) * 60);
    const waitMinutes = Math.max(5, modelWaitMin, queueBasedWaitMin);

    return {
      servers: c,
      waitMinutes,
      waitLabel: `Approx. ${waitMinutes} min`
    };
  }

  return {
    SERVERS,
    estimateWaitTime
  };
})();
