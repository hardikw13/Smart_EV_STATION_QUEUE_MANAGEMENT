/**
 * firebase_service.js
 * ---------------------------------------------------------
 * Sensor & Station Data Service for VoltQueue.
 *
 * Data flow:
 *   ESP32 sensors -> Firebase Realtime Database
 *   -> firebase_service.js -> VoltQueue Web App
 *
 * Until sensor data is connected, station status uses demo data.
 */

window.FirebaseSensorService = (function () {
  // Keep your existing Firebase web config object here.
  // For Firebase JS SDK v7.20.0 and later, measurementId is optional
  const firebaseConfig = {
    apiKey: "AIzaSyA_NxCWz9uitlIk4kP2bdOgsp3c5SiRY2s",
    authDomain: "voltqueue-b6aad.firebaseapp.com",
    databaseURL: "https://voltqueue-b6aad-default-rtdb.firebaseio.com",
    projectId: "voltqueue-b6aad",
    storageBucket: "voltqueue-b6aad.firebasestorage.app",
    messagingSenderId: "47694676477",
    appId: "1:47694676477:web:b98954da6a9439e89c9994",
    measurementId: "G-06LCPQW58N"
  };
  // Initialize Firebase (compat SDK)
  if (
    firebaseConfig.apiKey &&
    typeof firebase !== "undefined" &&
    !firebase.apps.length
  ) {
    firebase.initializeApp(firebaseConfig);
  }

  const auth =
    typeof firebase !== "undefined" && firebase.apps.length
      ? firebase.auth()
      : null;

  const db =
    typeof firebase !== "undefined" && firebase.apps.length
      ? firebase.database()
      : null;

  const MAP_CONFIG = {
    provider: null,
    apiKey: null
  };

  function isFirebaseConfigured() {
    return Boolean(
      firebaseConfig &&
      firebaseConfig.apiKey &&
      (firebaseConfig.databaseURL || firebaseConfig.projectId) &&
      auth &&
      db
    );
  }

  function isMapConfigured() {
    return Boolean(MAP_CONFIG && MAP_CONFIG.provider && MAP_CONFIG.apiKey);
  }

  /**
   * Normalize station data to 2 charging bays and calculate wait time.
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
   * Firebase station-data reading will be connected separately.
   */

  /**
   * Load station and bay sensor data from Firebase.
   */
  async function loadStationState() {
    try {
      if (!db) {
        throw new Error("Firebase Database is not initialized");
      }

      // Read actual ESP32 sensor data
      const snapshot = await db
        .ref("voltqueue/station_01/current")
        .once("value");

      const raw = snapshot.val();

      if (!raw || !raw.bay1 || !raw.bay2) {
        throw new Error("Station sensor data not found");
      }

      // Convert Firebase status to website status
      function getBayStatus(bay) {
        const status = String(bay.status || "").toUpperCase();

        if (status === "EMPTY") return "Available";

        return "Occupied";
      }

      const rawStation = {
        id: "station_01",
        name: "VoltQueue Charging Station",
        location: "VoltQueue Prototype Station",

        bays: [
          {
            id: "bay1",
            name: "Charging Bay 1",
            status: getBayStatus(raw.bay1),
            distanceCm: Number(raw.bay1.distance_cm) || 0
          },
          {
            id: "bay2",
            name: "Charging Bay 2",
            status: getBayStatus(raw.bay2),
            distanceCm: Number(raw.bay2.distance_cm) || 0
          }
        ],

        queueCount: Math.max(0, Number(raw.queue) || 0),
        entryCount: Number(raw.entry) || 0,
        exitCount: Number(raw.exit) || 0,
        servoStatus: raw.servo || "UNKNOWN"
      };

      const station = normalizeStation(rawStation);

      return {
        meta: {
          dataSource: "firebase",
          isDemo: false,
          firebaseConfigured: isFirebaseConfigured(),

          // Firebase read successful; hardware heartbeat
          // is not independently verified.
          iotConnected: false,

          mapConfigured: isMapConfigured(),
          lastUpdated: formatCurrentTime()
        },
        stations: [station]
      };

    } catch (err) {
      console.error("Firebase sensor read failed:", err);

      // Fallback to existing backend
      try {
        const backendData = await window.EVApi.getState();

        const stations = (backendData.stations || [])
          .map(normalizeStation);

        const isLiveIot = Boolean(
          backendData.meta && backendData.meta.iotConnected
        );

        return {
          meta: {
            dataSource: isLiveIot ? "iot" : "demo",
            isDemo: !isLiveIot,
            firebaseConfigured: isFirebaseConfigured(),
            iotConnected: isLiveIot,
            mapConfigured: isMapConfigured(),
            lastUpdated:
              (backendData.meta && backendData.meta.lastUpdated) ||
              formatCurrentTime()
          },
          stations
        };

      } catch (backendError) {
        console.error("Backend read failed:", backendError);

        const fallbackStations = JSON.parse(
          JSON.stringify(window.SAMPLE_DATA.stations)
        ).map(normalizeStation);

        return {
          meta: {
            dataSource: "demo",
            isDemo: true,
            firebaseConfigured: isFirebaseConfigured(),
            iotConnected: false,
            mapConfigured: isMapConfigured(),
            lastUpdated: `Demo Snapshot (${formatCurrentTime()})`
          },
          stations: fallbackStations
        };
      }
    }
  }


  const PREFS_KEY_PREFIX = "voltqueue_ev_prefs_";

  function loadUserPrefs(uid) {
    if (!uid) return {};
    try {
      const raw = localStorage.getItem(`${PREFS_KEY_PREFIX}${uid}`);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveUserPrefs(uid, prefs) {
    if (!uid) return;
    try {
      localStorage.setItem(
        `${PREFS_KEY_PREFIX}${uid}`,
        JSON.stringify({
          vehicle: prefs.vehicle || "EV Vehicle",
          connector: prefs.connector || "CCS2 (DC Fast)"
        })
      );
    } catch {
      // Ignore localStorage quota/access errors
    }
  }

  function buildAppUser(fbUser, overrides = {}) {
    const prefs = loadUserPrefs(fbUser.uid);
    const email = fbUser.email || "";
    const fallbackName = email ? email.split("@")[0] : "EV Driver";
    return {
      uid: fbUser.uid,
      name: overrides.name || fbUser.displayName || fallbackName,
      email,
      vehicle: overrides.vehicle || prefs.vehicle || "EV Vehicle",
      connector: overrides.connector || prefs.connector || "CCS2 (DC Fast)"
    };
  }

  function formatAuthError(err) {
    const code = err && err.code ? String(err.code) : "";
    switch (code) {
      case "auth/email-already-in-use":
        return "An account with this email already exists. Please sign in instead.";
      case "auth/invalid-email":
        return "Please enter a valid email address.";
      case "auth/weak-password":
        return "Password is too weak. Please use at least 6 characters.";
      case "auth/user-not-found":
      case "auth/wrong-password":
      case "auth/invalid-credential":
        return "Incorrect email or password. Please check your credentials and try again.";
      case "auth/user-disabled":
        return "This account has been disabled.";
      case "auth/too-many-requests":
        return "Too many attempts. Please wait a moment and try again.";
      case "auth/operation-not-allowed":
        return "Email/Password sign-in is not enabled in Firebase Console yet.";
      case "auth/network-request-failed":
        return "Network error while contacting Firebase. Check your internet connection.";
      default:
        return (err && err.message) || "Authentication failed. Please try again.";
    }
  }

  function getAuth() {
    return auth;
  }

  /**
   * Firebase Authentication: login with email and password.
   */
  async function login(email, password) {
    if (!auth) {
      throw new Error("Firebase Authentication is not initialized. Check your Firebase scripts and config.");
    }

    try {
      const result = await auth.signInWithEmailAndPassword(email, password);
      return {
        user: buildAppUser(result.user)
      };
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  }

  /**
   * Firebase Authentication: create account with email and password.
   */
  async function signup({ name, email, vehicle, password }) {
    if (!auth) {
      throw new Error("Firebase Authentication is not initialized. Check your Firebase scripts and config.");
    }

    try {
      const result = await auth.createUserWithEmailAndPassword(email, password);

      if (name) {
        await result.user.updateProfile({
          displayName: name
        });
      }

      const cleanVehicle = (vehicle || "").trim() || "EV Vehicle";
      saveUserPrefs(result.user.uid, {
        vehicle: cleanVehicle,
        connector: "CCS2 (DC Fast)"
      });

      return {
        user: buildAppUser(result.user, {
          name,
          vehicle: cleanVehicle,
          connector: "CCS2 (DC Fast)"
        })
      };
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  }

  /**
   * Save EV preferences locally for a Firebase-authenticated user.
   */
  function saveProfilePreferences(user) {
    if (user && user.uid) {
      saveUserPrefs(user.uid, {
        vehicle: user.vehicle,
        connector: user.connector
      });
    }
  }

  /**
   * Listen for Firebase Auth session changes (login/logout/reload).
   */
  function onAuthStateChanged(callback) {
    if (!auth) {
      return () => { };
    }
    return auth.onAuthStateChanged((fbUser) => {
      callback(fbUser ? buildAppUser(fbUser) : null);
    });
  }

  /**
   * Sign out the current Firebase user.
   */
  async function logout() {
    if (auth) {
      await auth.signOut();
    }
  }

  /**
   * Subscribe hook for future Firebase real-time sensor updates.
   */

  /**
   * Subscribe to real-time Firebase sensor updates.
   */
  function subscribeToSensors(onUpdate) {
    if (!db) {
      console.error("Firebase Database is not initialized");
      return () => { };
    }

    const stationRef = db.ref(
      "voltqueue/station_01/current"
    );

    const handleUpdate = (snapshot) => {
      const raw = snapshot.val();

      if (!raw || !raw.bay1 || !raw.bay2) {
        console.warn("Invalid Firebase sensor data");
        return;
      }

      function getBayStatus(bay) {
        const status = String(bay.status || "").toUpperCase();

        return status === "EMPTY"
          ? "Available"
          : "Occupied";
      }

      const rawStation = {
        id: "station_01",
        name: "VoltQueue Charging Station",
        location: "VoltQueue Prototype Station",

        bays: [
          {
            id: "bay1",
            name: "Charging Bay 1",
            status: getBayStatus(raw.bay1),
            distanceCm: Number(raw.bay1.distance_cm) || 0
          },
          {
            id: "bay2",
            name: "Charging Bay 2",
            status: getBayStatus(raw.bay2),
            distanceCm: Number(raw.bay2.distance_cm) || 0
          }
        ],

        queueCount: Math.max(0, Number(raw.queue) || 0),
        entryCount: Number(raw.entry) || 0,
        exitCount: Number(raw.exit) || 0,
        servoStatus: raw.servo || "UNKNOWN"
      };

      const station = normalizeStation(rawStation);

      onUpdate({
        meta: {
          dataSource: "firebase",
          isDemo: false,
          firebaseConfigured: isFirebaseConfigured(),
          iotConnected: false,
          mapConfigured: isMapConfigured(),
          lastUpdated: formatCurrentTime()
        },
        stations: [station]
      });
    };

    stationRef.on("value", handleUpdate, (error) => {
      console.error("Firebase listener error:", error);
    });

    // Stop listening when no longer required
    return () => {
      stationRef.off("value", handleUpdate);
    };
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
    getAuth,
    loadStationState,
    subscribeToSensors,
    login,
    signup,
    logout,
    onAuthStateChanged,
    saveProfilePreferences
  };
})();