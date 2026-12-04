/**
 * api.js
 * ---------------------------------------------------------
 * Handles HTTP communication with the Flask backend.
 * Sensor data loading and Firebase preparation live separately
 * in static/js/firebase_service.js.
 */

window.EVApi = (function () {
  const BASE_URL = ""; // Same origin when served by Flask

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

  async function getState() {
    return await request("/api/state");
  }

  async function searchCars(query) {
    const clean = (query || "").trim();
    if (!clean) {
      return { query: "", cars: [] };
    }
    return await request(`/api/cars?search=${encodeURIComponent(clean)}`);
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

  async function predictHybridWait(payload) {
    return await request("/api/predict/wait", {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
  }

  async function logSessionHistory(payload) {
    return await request("/api/history/session", {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
  }

  return {
    getState,
    searchCars,
    login,
    signup,
    updateProfile,
    predictHybridWait,
    logSessionHistory
  };
})();
