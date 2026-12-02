/**
 * firebase_service.js
 * ---------------------------------------------------------
 * Sensor & Station Data Service for VoltQueue.
 *
 * Planned Live Data Flow:
 *   ESP32 (IR / Ultrasonic Sensors)
 *     -> Firebase Realtime Database / Firestore (or Flask /api/iot/sensor)
 *     -> firebase_service.js
 *     -> VoltQueue Web App UI
 *
 * IMPORTANT:
 *   - Firebase is NOT configured yet, so FIREBASE_CONFIG is null.
 *   - Never invent Firebase credentials or claim Firebase is connected
 *     when it is not.
 *   - Until Firebase credentials are added below, this service loads
 *     clearly labelled DEMO data (from Flask /api/state or sample_data.js).
 */

window.FirebaseSensorService = (function () {
  // Replace `null` with your Firebase project's web config object when ready:
  // {
  //   apiKey: "...",
  //   authDomain: "...",
  //   databaseURL: "https://<project-id>.firebaseio.com",
  //   projectId: "..."
  // }
  const FIREBASE_CONFIG = null;

  // Replace `null` with your map provider key when real map tiles & GPS
  // station coordinates are ready (e.g., Google Maps or Mapbox).
  const MAP_CONFIG = {
    provider: null,
    apiKey: null
  };

  function isFirebaseConfigured() {
    return Boolean(
      FIREBASE_CONFIG &&
        FIREBASE_CONFIG.apiKey &&
        (FIREBASE_CONFIG.databaseURL || FIREBASE_CONFIG.projectId)
    );
  }

  function isMapConfigured() {
    return Boolean(MAP_CONFIG && MAP_CONFIG.provider && MAP_CONFIG.apiKey);
  }

  /**
   * Normalize a station object so UI code always receives consistent
   * 2-bay counts and wait-time estimates from QueueModel.
   */
  function normalizeStation(rawStation) {
    const bays = (rawStation.bays || []).slice(0, 2);
    const availableBays = bays.filter((b) => b.status === "Available").length;
    const occupiedBays = bays.length - availableBays;
    const queueCount = Math.max(0, Number(rawStation.queueCount) || 0);

    const waitInfo = window.QueueModel.estimateWaitTime({
      availableBays,
      queueCount,
      arrivalRate: rawStation.arrivalRate,
      serviceRate: rawStation.serviceRate
    });

    return {
      ...rawStation,
      bays,
      totalBays: bays.length,
      availableBays,
      occupiedBays,
      queueCount,
      waitMinutes: waitInfo.waitMinutes,
      waitLabel: waitInfo.waitLabel
    };
  }

  /**
   * Load station & bay sensor state.
   * When Firebase is configured, add your Firebase Realtime DB / Firestore
   * read here. Until then, returns clearly labelled DEMO data.
   */
  async function loadStationState() {
    if (isFirebaseConfigured()) {
      // Integration point for Firebase SDK:
      // 1. Initialize Firebase app with FIREBASE_CONFIG
      // 2. Read `/stations` snapshot from Firebase Realtime DB or Firestore
      // 3. Return normalized stations with isDemo: false, firebaseConfigured: true
    }

    try {
      const backendData = await window.EVApi.getState();
      const stations = (backendData.stations || []).map(normalizeStation);
      const isLiveIot = Boolean(backendData.meta && backendData.meta.iotConnected);

      return {
        meta: {
          dataSource: isLiveIot ? "iot" : "demo",
          isDemo: !isLiveIot,
          firebaseConfigured: false,
          iotConnected: isLiveIot,
          mapConfigured: isMapConfigured(),
          lastUpdated: (backendData.meta && backendData.meta.lastUpdated) || formatCurrentTime()
        },
        stations
      };
    } catch (err) {
      const fallbackStations = JSON.parse(JSON.stringify(window.SAMPLE_DATA.stations)).map(
        normalizeStation
      );
      return {
        meta: {
          dataSource: "demo",
          isDemo: true,
          firebaseConfigured: false,
          iotConnected: false,
          mapConfigured: isMapConfigured(),
          lastUpdated: `Demo Snapshot (${formatCurrentTime()})`
        },
        stations: fallbackStations
      };
    }
  }

  /**
   * Subscribe hook for future Firebase real-time `onValue` listener.
   */
  function subscribeToSensors(onUpdate) {
    if (isFirebaseConfigured()) {
      // Future Firebase real-time listener goes here.
    }
    return () => {};
  }

  function formatCurrentTime() {
    return new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }

  return {
    isFirebaseConfigured,
    isMapConfigured,
    loadStationState,
    subscribeToSensors
  };
})();
