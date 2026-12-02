/**
 * queue_model.js
 * ---------------------------------------------------------
 * M/M/4 Queueing Model Calculator (c = 4 charging bays).
 *
 * Uses the standard Erlang-C multi-server queueing formulas:
 *   - lambda (λ): arrival rate (vehicles per hour)
 *   - mu (μ):     service rate per charging bay (vehicles per hour)
 *   - c = 4:      number of charging bays (servers)
 *   - rho (ρ):    utilization factor = λ / (c * μ)
 *
 * Kept in its own file so the queueing logic can be updated
 * independently of the UI.
 */

window.QueueModel = (function () {
  const SERVERS = 4; // 4 charging bays

  function factorial(n) {
    let result = 1;
    for (let i = 2; i <= n; i++) {
      result *= i;
    }
    return result;
  }

  /**
   * Calculate M/M/4 metrics.
   * @param {number} arrivalRate - vehicles per hour (lambda)
   * @param {number} serviceRate - vehicles per hour per bay (mu)
   * @param {number} observedQueueCount - current vehicles waiting (optional adjustment)
   */
  function calculateMM4(arrivalRate, serviceRate, observedQueueCount = 0) {
    const c = SERVERS;
    const lambda = Math.max(0.01, Number(arrivalRate) || 0.01);
    const mu = Math.max(0.01, Number(serviceRate) || 0.01);
    const a = lambda / mu; // offered traffic (Erlangs)
    const rho = lambda / (c * mu); // server utilization

    // If system is saturated (rho >= 1), Erlang-C steady-state queue grows unbounded
    if (rho >= 1) {
      const fallbackWaitMin = Math.round(((observedQueueCount + 1) / (c * mu)) * 60);
      return {
        servers: c,
        arrivalRate: lambda,
        serviceRate: mu,
        utilization: Number(rho.toFixed(2)),
        isStable: false,
        probWait: 100,
        lq: observedQueueCount,
        wqMinutes: Math.max(15, fallbackWaitMin),
        totalTimeMinutes: Math.max(15, fallbackWaitMin) + Math.round(60 / mu)
      };
    }

    // Step 1: Compute P0 (probability that 0 vehicles are in the system)
    let sumTerms = 0;
    for (let n = 0; n < c; n++) {
      sumTerms += Math.pow(a, n) / factorial(n);
    }
    const lastTerm = (Math.pow(a, c) / factorial(c)) * (1 / (1 - rho));
    const p0 = 1 / (sumTerms + lastTerm);

    // Step 2: Erlang-C probability that an arriving EV must wait (all 4 bays busy)
    const probWait = ((Math.pow(a, c) / factorial(c)) * (1 / (1 - rho))) * p0;

    // Step 3: Expected queue length (Lq) and expected waiting time in queue (Wq)
    const lq = probWait * (rho / (1 - rho));
    const wqHours = lq / lambda;
    const wqMinutes = wqHours * 60;
    const totalTimeMinutes = wqMinutes + 60 / mu;

    return {
      servers: c,
      arrivalRate: lambda,
      serviceRate: mu,
      utilization: Number(rho.toFixed(2)),
      isStable: true,
      probWait: Math.round(probWait * 100),
      lq: Number(lq.toFixed(2)),
      wqMinutes: Math.round(wqMinutes),
      totalTimeMinutes: Math.round(totalTimeMinutes)
    };
  }

  return {
    SERVERS,
    calculateMM4
  };
})();
