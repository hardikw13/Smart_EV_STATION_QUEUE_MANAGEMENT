/**
 * api.js
 * ---------------------------------------------------------
 * Handles all communication with the Python Flask backend.
 *
 * If the Flask server is unreachable (e.g., opening the HTML
 * directly without Flask), every method falls back cleanly
 * to window.SAMPLE_DATA so the UI still works for demos.
 *
 * Map API Configuration Note:
 * To integrate Google Maps or Mapbox later, store your API key
 * on the backend or in a config object here and initialize the
 * map inside the Stations section instead of the SVG fallback.
 * Never hardcode fake/placeholder keys.
 */

window.EVApi = (function () {
  const BASE_URL = ""; // Same origin when served by Flask (http://127.0.0.1:5000)

  async function request(path, options = {}) {
    const response = await fetch(`${BASE_URL}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...options
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "Request failed");
    }
    return data;
  }

  /**
   * Fetch all stations, bays, queue state, and M/M/4 metrics from Flask.
   * Falls back to SAMPLE_DATA if backend is offline.
   */
  async function getState() {
    try {
      const data = await request("/api/state");
      return { fromBackend: true, ...data };
    } catch (err) {
      return {
        fromBackend: false,
        meta: { ...window.SAMPLE_DATA.meta, lastUpdated: "Offline Sample Mode" },
        stations: JSON.parse(JSON.stringify(window.SAMPLE_DATA.stations))
      };
    }
  }

  async function joinQueue(stationId, vehicle, driverName) {
    try {
      return await request("/api/queue/join", {
        method: "POST",
        body: JSON.stringify({ station_id: stationId, vehicle, driver: driverName })
      });
    } catch (err) {
      return { offline: true, error: err.message };
    }
  }

  async function leaveQueue(stationId, ticketId) {
    try {
      return await request("/api/queue/leave", {
        method: "POST",
        body: JSON.stringify({ station_id: stationId, ticket_id: ticketId })
      });
    } catch (err) {
      return { offline: true, error: err.message };
    }
  }

  async function calculateMM4(arrivalRate, serviceRate, observedQueueCount) {
    try {
      return await request("/api/queue/calculate", {
        method: "POST",
        body: JSON.stringify({
          arrival_rate: arrivalRate,
          service_rate: serviceRate,
          observed_queue_count: observedQueueCount
        })
      });
    } catch (err) {
      // Fallback to client-side queue_model.js
      return window.QueueModel.calculateMM4(arrivalRate, serviceRate, observedQueueCount);
    }
  }

  async function login(email, password) {
    return await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });
  }

  async function signup(payload) {
    return await request("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  }

  async function updateProfile(payload) {
    return await request("/api/auth/profile", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  }

  return {
    getState,
    joinQueue,
    leaveQueue,
    calculateMM4,
    login,
    signup,
    updateProfile
  };
})();
