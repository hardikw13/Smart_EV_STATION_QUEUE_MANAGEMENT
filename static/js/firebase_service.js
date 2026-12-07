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

  function isBaySensorEmptyStatus(rawStatus) {
    const status = String(rawStatus || "").trim().toUpperCase();
    return status === "EMPTY" || status === "CHECK" || status === "CHECKING";
  }

  function getBayStatusFromSensor(bay) {
    const rawStatus = typeof bay === "string" ? bay : bay && bay.status;
    return isBaySensorEmptyStatus(rawStatus) ? "Available" : "Occupied";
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

      // Convert Firebase status and sensor fields safely (EMPTY and CHECK mean bay clear/empty)
      function parseDistanceCm(bay) {
        if (!bay || bay.distance_cm == null || bay.distance_cm === "") return null;
        const n = Number(bay.distance_cm);
        return Number.isFinite(n) ? n : null;
      }

      const sensorUpdatedAtMs = parseSensorTimestampMs(raw);
      const isStale = sensorUpdatedAtMs != null && (Date.now() - sensorUpdatedAtMs) > 86400000;

      const bay1Status = getBayStatusFromSensor(raw.bay1);
      const bay2Status = getBayStatusFromSensor(raw.bay2);
      const rawStation = {
        id: "station_01",
        name: "VoltQueue Charging Station",
        location: "VoltQueue Prototype Station",

        bays: [
          {
            id: "bay1",
            name: "Charging Bay 1",
            status: bay1Status,
            distanceCm: parseDistanceCm(raw.bay1)
          },
          {
            id: "bay2",
            name: "Charging Bay 2",
            status: bay2Status,
            distanceCm: parseDistanceCm(raw.bay2)
          }
        ],

        queueCount: computeHardwareQueueCount(raw, bay1Status, bay2Status),
        entryCount: Number(raw.entry) || 0,
        exitCount: Number(raw.exit) || 0,
        servoStatus: raw.servo || "UNKNOWN",
        sensorUpdatedAtMs
      };

      const station = normalizeStation(rawStation);

      return {
        meta: {
          dataSource: "firebase",
          isDemo: false,
          firebaseConfigured: isFirebaseConfigured(),
          iotConnected: !isStale,
          iotStale: isStale,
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

  function hasActiveAuthSession() {
    return Boolean(auth && auth.currentUser);
  }

  /**
   * Subscribe to real-time Firebase sensor updates (requires authenticated Firebase user).
   */
  function subscribeToSensors(onUpdate, onError) {
    if (!db || !auth || !auth.currentUser) {
      return null;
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

      function parseDistanceCm(bay) {
        if (!bay || bay.distance_cm == null || bay.distance_cm === "") return null;
        const n = Number(bay.distance_cm);
        return Number.isFinite(n) ? n : null;
      }

      const sensorUpdatedAtMs = parseSensorTimestampMs(raw);
      const isStale = sensorUpdatedAtMs != null && (Date.now() - sensorUpdatedAtMs) > 86400000;

      const bay1Status = getBayStatusFromSensor(raw.bay1);
      const bay2Status = getBayStatusFromSensor(raw.bay2);
      const rawStation = {
        id: "station_01",
        name: "VoltQueue Charging Station",
        location: "VoltQueue Prototype Station",

        bays: [
          {
            id: "bay1",
            name: "Charging Bay 1",
            status: bay1Status,
            distanceCm: parseDistanceCm(raw.bay1)
          },
          {
            id: "bay2",
            name: "Charging Bay 2",
            status: bay2Status,
            distanceCm: parseDistanceCm(raw.bay2)
          }
        ],

        queueCount: computeHardwareQueueCount(raw, bay1Status, bay2Status),
        entryCount: Number(raw.entry) || 0,
        exitCount: Number(raw.exit) || 0,
        servoStatus: raw.servo || "UNKNOWN",
        sensorUpdatedAtMs
      };

      const station = normalizeStation(rawStation);

      onUpdate({
        meta: {
          dataSource: "firebase",
          isDemo: false,
          firebaseConfigured: isFirebaseConfigured(),
          iotConnected: !isStale,
          iotStale: isStale,
          mapConfigured: isMapConfigured(),
          lastUpdated: formatCurrentTime()
        },
        stations: [station]
      });
    };

    stationRef.on("value", handleUpdate, (error) => {
      console.error("Firebase listener error:", error);
      if (typeof onError === "function") onError(error);
    });

    // Stop listening when no longer required
    return () => {
      stationRef.off("value", handleUpdate);
    };
  }

  // ==================== SHARED MULTI-USER QUEUE (FIREBASE RTDB) ====================

  function normalizeStationId(stationId = "station_01") {
    const raw = typeof stationId === "string" ? stationId.trim() : "";
    if (!raw || raw === "stn-1") return "station_01";
    return raw;
  }

  function getQueueEntriesRef(stationId = "station_01") {
    const normalizedId = normalizeStationId(stationId);
    return db ? db.ref(`voltqueue/${normalizedId}/queue_entries`) : null;
  }

  function getNextSeqRef(stationId = "station_01") {
    const normalizedId = normalizeStationId(stationId);
    return db ? db.ref(`voltqueue/${normalizedId}/queue_meta/next_seq`) : null;
  }

  function getUserActiveQueueRef(stationId = "station_01", uid) {
    const normalizedId = normalizeStationId(stationId);
    return db && uid ? db.ref(`voltqueue/${normalizedId}/user_active_queue/${uid}`) : null;
  }

  function getBaySessionsRef(stationId = "station_01") {
    const normalizedId = normalizeStationId(stationId);
    return db ? db.ref(`voltqueue/${normalizedId}/bay_sessions`) : null;
  }

  const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1);

  function parseSensorTimestampMs(payload) {
    const rawTs = payload.updated_at ?? payload.timestamp ?? payload.ts ?? payload.lastUpdatedMs ?? null;
    if (rawTs == null || rawTs === "") return null;
    const num = Number(rawTs);
    if (Number.isFinite(num) && num > 0) {
      const ms = num < 1e12 ? Math.round(num * 1000) : Math.round(num);
      return ms >= MIN_VALID_EPOCH_MS ? ms : null;
    }
    const parsed = Date.parse(String(rawTs));
    return Number.isFinite(parsed) && parsed >= MIN_VALID_EPOCH_MS ? parsed : null;
  }

  function computeHardwareQueueCount(raw, bay1Status, bay2Status) {
    const occupiedBays =
      (bay1Status === "Occupied" ? 1 : 0) + (bay2Status === "Occupied" ? 1 : 0);
    const isRawEmpty = (bay) =>
      String((typeof bay === "string" ? bay : bay && bay.status) || "").trim().toUpperCase() === "EMPTY";
    const activeSensorBays =
      raw && raw.bay1 && raw.bay2
        ? (!isRawEmpty(raw.bay1) ? 1 : 0) + (!isRawEmpty(raw.bay2) ? 1 : 0)
        : occupiedBays;
    const baysCounted = Math.max(occupiedBays, activeSensorBays);

    // No cars in either bay (both EMPTY) -> physical waiting queue is 0
    if (baysCounted === 0) {
      return 0;
    }

    if (raw && (raw.entry != null || raw.exit != null)) {
      const entryCount = Math.max(0, Number(raw.entry) || 0);
      const exitCount = Math.max(0, Number(raw.exit) || 0);
      if (entryCount > 0 || exitCount > 0) {
        return Math.max(0, entryCount - exitCount - baysCounted);
      }
    }
    return occupiedBays >= 2 ? Math.max(0, Number(raw && raw.queue) || 0) : 0;
  }

  function computeHardwareAheadForEntry(entry, station) {
    const currentHardwareQueue = station ? Math.max(0, Number(station.queueCount) || 0) : 0;
    if (!entry || entry.hardwareQueueAtJoin == null) {
      return currentHardwareQueue;
    }
    const snapshotAtJoin = Math.max(0, Number(entry.hardwareQueueAtJoin) || 0);
    return Math.min(snapshotAtJoin, currentHardwareQueue);
  }

  function normalizeBayId(rawId, index = 0) {
    if (rawId === "bay1" || rawId === 1 || rawId === "1") return "bay1";
    if (rawId === "bay2" || rawId === 2 || rawId === "2") return "bay2";
    return index === 0 ? "bay1" : "bay2";
  }

  /**
   * Combine ESP32 hardware sensor state with software bay_sessions state
   * WITHOUT overwriting hardware sensor readings.
   *
   * - Hardware occupancy is preserved separately as `hardwareStatus`.
   * - Software session state is preserved separately as `sessionStatus`.
   * - A bay is only considered available if BOTH sensor == Available AND
   *   no active/awaiting-exit software session holds it.
   */
  function mergeStationBayStates(station, baySessionsMap = {}, currentUid = null) {
    if (!station) return station;
    const sessions = baySessionsMap || {};

    const mergedBays = (station.bays || []).slice(0, 2).map((bay, idx) => {
      const bayKey = normalizeBayId(bay.id, idx);
      const hardwareStatus = bay.status === "Available" ? "Available" : "Occupied";
      const session = sessions[bayKey] || null;
      const rawSessionStatus = session && session.status ? session.status : "idle";
      const isMySession = Boolean(currentUid && session && session.uid === currentUid);

      // If a session finished ("awaiting_vehicle_exit") and hardware now reads Available (EMPTY),
      // the physical vehicle has exited so the bay is clear again.
      const effectiveSessionStatus =
        rawSessionStatus === "awaiting_vehicle_exit" && hardwareStatus === "Available"
          ? "idle"
          : rawSessionStatus;

      const effectiveAvailable =
        hardwareStatus === "Available" && effectiveSessionStatus === "idle";

      let sessionLabel = "Ready for Next EV";
      let sensorNote = hardwareStatus === "Available" ? "Sensor: Clear" : "Sensor: Vehicle Detected";

      if (effectiveSessionStatus === "charging") {
        sessionLabel = isMySession ? "Your Charging Session (Active)" : "Active Charging Session";
        if (hardwareStatus === "Available") {
          sensorNote = "Sensor: Bay Clear (Plug-in pending)";
        }
      } else if (effectiveSessionStatus === "awaiting_vehicle_exit") {
        sessionLabel = "Session Completed — Awaiting Physical Exit";
        sensorNote = "Sensor: Vehicle Still Detected";
      } else if (hardwareStatus === "Occupied") {
        sessionLabel = "Unassigned Occupancy (No Active User Session)";
      }

      return {
        ...bay,
        bayKey,
        hardwareStatus,
        sessionStatus: effectiveSessionStatus,
        isMySession,
        effectiveAvailable,
        status: effectiveAvailable ? "Available" : "Occupied",
        sessionLabel,
        sensorNote
      };
    });

    const availableBays = mergedBays.filter((b) => b.effectiveAvailable).length;
    const occupiedBays = mergedBays.length - availableBays;

    return {
      ...station,
      bays: mergedBays,
      availableBays,
      occupiedBays,
      totalBays: mergedBays.length
    };
  }

  /**
   * Clean up any bay_sessions still marked "awaiting_vehicle_exit" once
   * the ESP32 hardware sensor confirms the bay is EMPTY.
   */
  async function syncClearedAwaitingBays(stationId, station, baySessionsMap = {}) {
    if (!db || !auth || !auth.currentUser || !station) return;
    const sessions = baySessionsMap || {};

    for (let idx = 0; idx < (station.bays || []).length; idx++) {
      const bay = station.bays[idx];
      const bayKey = normalizeBayId(bay.id, idx);
      const session = sessions[bayKey];
      const hardwareStatus = bay.hardwareStatus || bay.status;

      if (session && session.status === "awaiting_vehicle_exit" && hardwareStatus === "Available") {
        const bayRef = db.ref(`voltqueue/${stationId}/bay_sessions/${bayKey}`);
        try {
          await bayRef.transaction((current) => {
            if (!current || current.status !== "awaiting_vehicle_exit") {
              return; // Nothing to clear
            }
            return {
              bayId: bayKey,
              status: "idle",
              entryId: null,
              uid: null,
              vehicle: null,
              startedAt: null,
              completedAt: current.completedAt || firebase.database.ServerValue.TIMESTAMP,
              updatedAt: firebase.database.ServerValue.TIMESTAMP
            };
          });
        } catch {
          // Ignore if another client already cleared it or rules reject
        }
      }
    }
  }

  const MAX_WAITING_AGE_MS = 3 * 60 * 60 * 1000; // 3 hours max lifetime for waiting entries

  function isWaitingEntryExpired(entry, nowMs = Date.now()) {
    if (!entry) return true;
    if (entry.expiresAt != null && Number(entry.expiresAt) > 0 && nowMs > Number(entry.expiresAt)) {
      return true;
    }
    const ts = Number(entry.updatedAt || entry.createdAt || 0);
    if (ts > 0 && (nowMs - ts) > MAX_WAITING_AGE_MS) {
      return true;
    }
    return false;
  }

  function getFifoSequenceKey(entry) {
    const seq = Number(entry && entry.sequence);
    return Number.isFinite(seq) && seq > 0 ? seq : Number.MAX_SAFE_INTEGER;
  }

  function sortWaitingEntries(entriesMap) {
    const nowMs = Date.now();
    const rawList = Object.values(entriesMap || {}).filter((entry) => {
      if (!entry || typeof entry.uid !== "string" || !entry.uid.trim()) return false;
      if (entry.status !== "waiting") return false;
      if (isWaitingEntryExpired(entry, nowMs)) return false;
      return true;
    });
    rawList.sort((a, b) => {
      const seqDiff = getFifoSequenceKey(a) - getFifoSequenceKey(b);
      if (seqDiff !== 0) return seqDiff;
      const timeDiff = (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
      if (timeDiff !== 0) return timeDiff;
      return String(a.entryId || "").localeCompare(String(b.entryId || ""));
    });

    // Enforce one active waiting entry per UID (keeping earliest permanent FIFO sequence)
    const seenUids = new Set();
    const uniqueList = [];
    for (const entry of rawList) {
      if (seenUids.has(entry.uid)) continue;
      seenUids.add(entry.uid);
      uniqueList.push(entry);
    }
    return uniqueList;
  }

  function getWaitingQueueCount(entriesMap) {
    const waiting = sortWaitingEntries(entriesMap);
    console.log("[VoltQueue Debug] Stage 4-5 (getWaitingQueueCount):", {
      rawEntryCount: Object.keys(entriesMap || {}).length,
      waitingEntries: waiting.map((e) => ({
        entryId: e.entryId,
        uid: e.uid,
        status: e.status,
        sequence: e.sequence,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt
      })),
      finalWaitingCount: waiting.length
    });
    return waiting.length;
  }

  /**
   * Compute ONLY the current authenticated user's queue position,
   * vehicles ahead, status, and personalized M/M/2 wait time from
   * genuinely active waiting queue entries (single source of truth).
   * Never double-counts ESP32 hardware entry counters or non-waiting statuses.
   */
  function computePersonalQueueState(entriesMap, currentUid, station, chargingEstimate = null) {
    const availBays = station ? Number(station.availableBays) || 0 : 0;
    const totalBays = station ? Number(station.totalBays) || 2 : 2;
    const occBays = station ? Number(station.occupiedBays) || Math.max(0, totalBays - availBays) : 0;
    const hardwareQueueCount = station ? Math.max(0, Number(station.queueCount) || 0) : 0;
    const waitingEntries = sortWaitingEntries(entriesMap);
    const appWaitingCount = waitingEntries.length;
    const totalWaitingCount = hardwareQueueCount + appWaitingCount;

    if (!currentUid) {
      return {
        status: "unauthenticated",
        entryId: null,
        assignedBayId: null,
        hardwareWaitingCount: hardwareQueueCount,
        appWaitingCount,
        totalWaitingCount,
        queuePosition: null,
        vehiclesAhead: 0,
        availableBays: availBays,
        occupiedBays: occBays,
        totalBays,
        waitMinutes: null,
        waitLabel: "--",
        vehicle: null
      };
    }

    const allEntries = Object.values(entriesMap || {}).filter(Boolean);

    // 1. Active charging entry for this UID (NOT counted in waiting queue)
    const chargingEntry = allEntries.find(
      (e) => e.uid === currentUid && e.status === "charging"
    );
    if (chargingEntry) {
      return {
        status: "charging",
        entryId: chargingEntry.entryId,
        assignedBayId: chargingEntry.bayId || null,
        sequence: chargingEntry.sequence,
        hardwareWaitingCount: hardwareQueueCount,
        appWaitingCount,
        totalWaitingCount,
        queuePosition: null,
        vehiclesAhead: 0,
        availableBays: availBays,
        occupiedBays: occBays,
        totalBays,
        waitMinutes: 0,
        waitLabel: "0 min (Charging now)",
        vehicle: chargingEntry.vehicle || "EV"
      };
    }

    // 2. Active waiting entry for this UID (frozen hardware snapshot + strict FIFO smaller sequences)
    const waitingIdx = waitingEntries.findIndex((e) => e.uid === currentUid);
    if (waitingIdx !== -1) {
      const myEntry = waitingEntries[waitingIdx];
      const mySeq = getFifoSequenceKey(myEntry);
      const hardwareAhead = computeHardwareAheadForEntry(myEntry, station);
      const appVehiclesAhead = waitingEntries.filter(
        (e) => e.uid !== currentUid && getFifoSequenceKey(e) < mySeq
      ).length;
      const vehiclesAhead = hardwareAhead + appVehiclesAhead;
      const queuePosition = vehiclesAhead + 1;
      const waitInfo = window.QueueModel.estimatePersonalWaitTime({
        vehiclesAhead,
        availableBays: availBays,
        occupiedBays: occBays,
        arrivalRate: (station && station.arrivalRate) || 2.0,
        serviceRate: (station && station.serviceRate) || (60 / 34),
        avgServiceMinutes:
          chargingEstimate && chargingEstimate.chargingMinutes
            ? chargingEstimate.chargingMinutes
            : null
      });

      return {
        status: "waiting",
        entryId: myEntry.entryId,
        assignedBayId: null,
        sequence: myEntry.sequence,
        totalWaitingCount,
        queuePosition,
        vehiclesAhead,
        availableBays: availBays,
        occupiedBays: occBays,
        totalBays,
        waitMinutes: waitInfo.waitMinutes,
        waitLabel: waitInfo.waitLabel,
        serviceRate: waitInfo.serviceRate,
        vehicle: myEntry.vehicle || "EV"
      };
    }

    // 3. Most recent historical entry for this UID (to detect "completed" vs "cancelled")
    const userHistory = allEntries
      .filter((e) => e.uid === currentUid)
      .sort((a, b) => {
        const uDiff = (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
        if (uDiff !== 0) return uDiff;
        return (Number(b.sequence) || 0) - (Number(a.sequence) || 0);
      });

    if (userHistory.length > 0 && userHistory[0].status === "completed") {
      return {
        status: "completed",
        entryId: userHistory[0].entryId,
        assignedBayId: userHistory[0].bayId || null,
        sequence: userHistory[0].sequence,
        totalWaitingCount,
        queuePosition: null,
        vehiclesAhead: 0,
        availableBays: availBays,
        occupiedBays: occBays,
        totalBays,
        waitMinutes: 0,
        waitLabel: "Session completed",
        vehicle: userHistory[0].vehicle || "EV"
      };
    }

    return {
      status: "not_in_queue",
      entryId: null,
      assignedBayId: null,
      totalWaitingCount,
      queuePosition: null,
      vehiclesAhead: 0,
      availableBays: availBays,
      occupiedBays: occBays,
      totalBays,
      waitMinutes: null,
      waitLabel: "--",
      vehicle: null
    };
  }

  /**
   * Atomically join the shared Firebase station queue for the signed-in UID.
   * Uses RTDB transactions to prevent duplicate joins and race conditions.
   */
  async function joinStationQueue(stationId = "station_01", vehicleLabel = "EV", hardwareSnapshot = null) {
    if (!db || !auth || !auth.currentUser) {
      throw new Error("Please sign in with your account to join the charging queue.");
    }
    const normalizedId = normalizeStationId(stationId);
    if (!normalizedId) {
      throw new Error("No valid charging station selected.");
    }

    const uid = auth.currentUser.uid;
    const entriesRef = getQueueEntriesRef(normalizedId);
    const activeRef = getUserActiveQueueRef(normalizedId, uid);
    const seqRef = getNextSeqRef(normalizedId);
    const cleanVehicle = String(vehicleLabel || "EV").trim().slice(0, 80) || "EV";

    let hwQueueAtJoin =
      hardwareSnapshot && hardwareSnapshot.queueCount != null
        ? Math.max(0, Number(hardwareSnapshot.queueCount) || 0)
        : null;
    let hwExitAtJoin =
      hardwareSnapshot && hardwareSnapshot.exitCount != null
        ? Math.max(0, Number(hardwareSnapshot.exitCount) || 0)
        : null;

    if (hwQueueAtJoin == null || hwExitAtJoin == null) {
      try {
        const curSnap = await db.ref(`voltqueue/${normalizedId}/current`).once("value");
        const rawCur = curSnap.val();
        if (rawCur) {
          const b1 = getBayStatusFromSensor(rawCur.bay1);
          const b2 = getBayStatusFromSensor(rawCur.bay2);
          if (hwQueueAtJoin == null) hwQueueAtJoin = computeHardwareQueueCount(rawCur, b1, b2);
          if (hwExitAtJoin == null) hwExitAtJoin = Math.max(0, Number(rawCur.exit) || 0);
        }
      } catch {
        // Fallback to 0 if current sensor snapshot unavailable
      }
    }
    hwQueueAtJoin = Math.max(0, Number(hwQueueAtJoin) || 0);
    hwExitAtJoin = Math.max(0, Number(hwExitAtJoin) || 0);

    // Step 1: Reject if user already has an active waiting or charging entry
    const existingSnap = await entriesRef.once("value");
    const existingMap = existingSnap.val() || {};
    const nowCheckMs = Date.now();
    const existingActive = Object.values(existingMap).find(
      (entry) =>
        entry &&
        entry.uid === uid &&
        (entry.status === "charging" ||
          (entry.status === "waiting" && !isWaitingEntryExpired(entry, nowCheckMs)))
    );
    if (existingActive) {
      await activeRef.set({
        entryId: existingActive.entryId,
        stationId: normalizedId,
        status: existingActive.status,
        sequence: existingActive.sequence,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      });
      throw new Error(
        existingActive.status === "charging"
          ? "You already have an active charging session at this station."
          : "You already have an active entry in the waiting queue."
      );
    }

    // Step 2: Atomic per-UID claim transaction to block simultaneous double-joins across tabs/clicks
    const newEntryRef = entriesRef.push();
    const entryId = newEntryRef.key;
    const nowMs = Date.now();

    const claimTx = await activeRef.transaction((current) => {
      if (current) {
        if (current.status === "claiming") {
          const lockAgeMs = current.updatedAt ? nowMs - Number(current.updatedAt) : 0;
          if (!current.updatedAt || lockAgeMs < 15000) {
            return; // Abort: another concurrent join request is in progress
          }
        } else if (current.status === "waiting" || current.status === "charging") {
          const linkedEntry = current.entryId ? existingMap[current.entryId] : null;
          const isStillActive =
            linkedEntry &&
            linkedEntry.uid === uid &&
            (linkedEntry.status === "charging" ||
              (linkedEntry.status === "waiting" && !isWaitingEntryExpired(linkedEntry, nowMs)));
          if (isStillActive) {
            return; // Abort: active entry exists
          }
        }
      }
      return {
        entryId,
        stationId: normalizedId,
        status: "claiming",
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      };
    });

    if (!claimTx.committed) {
      throw new Error("You already have an active or in-progress entry in the queue.");
    }

    // Step 3: Atomic monotonic sequence assignment across simultaneous users
    try {
      const seqTx = await seqRef.transaction((currentSeq) => {
        const n = Number(currentSeq);
        return Number.isFinite(n) && n > 0 ? Math.floor(n) + 1 : 1;
      });
      if (!seqTx.committed) {
        throw new Error("Could not assign queue sequence. Please try again.");
      }

      const sequence = seqTx.snapshot.val();
      const entry = {
        entryId,
        uid,
        stationId: normalizedId,
        vehicle: cleanVehicle,
        status: "waiting",
        sequence,
        hardwareQueueAtJoin: hwQueueAtJoin,
        exitCountAtJoin: hwExitAtJoin,
        expiresAt: Date.now() + MAX_WAITING_AGE_MS,
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      };

      await newEntryRef.set(entry);
      await activeRef.set({
        entryId,
        stationId: normalizedId,
        status: "waiting",
        sequence,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      });

      return { alreadyInQueue: false, entry };
    } catch (err) {
      try {
        await newEntryRef.remove();
      } catch {
        // Ignore cleanup failure
      }
      try {
        await activeRef.remove();
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  /**
   * Atomically assign an available charging bay and transition the eligible
   * user from WAITING -> CHARGING without overwriting ESP32 sensor readings.
   */
  async function startChargingSession(stationId = "station_01", entryId, mergedStation, baySessionsMap = {}) {
    if (!db || !auth || !auth.currentUser) {
      throw new Error("Please sign in to start charging.");
    }
    if (!entryId) {
      throw new Error("No queue entry found.");
    }

    const normalizedId = normalizeStationId(stationId);
    const uid = auth.currentUser.uid;
    const entriesRef = getQueueEntriesRef(normalizedId);
    const baySessionsRef = getBaySessionsRef(normalizedId);
    const [entriesSnap, baySessionsSnap] = await Promise.all([
      entriesRef.once("value"),
      baySessionsRef ? baySessionsRef.once("value") : Promise.resolve(null)
    ]);
    const entriesMap = entriesSnap.val() || {};
    const freshBaySessions = (baySessionsSnap && baySessionsSnap.val()) || baySessionsMap || {};
    const waitingEntries = sortWaitingEntries(entriesMap);
    const waitingIdx = waitingEntries.findIndex((e) => e.uid === uid && e.entryId === entryId);
    if (waitingIdx === -1) {
      throw new Error("Your active waiting queue entry was not found.");
    }

    const myEntry = waitingEntries[waitingIdx];
    const mySeq = getFifoSequenceKey(myEntry);
    const appVehiclesAhead = waitingEntries.filter(
      (e) => e.uid !== uid && getFifoSequenceKey(e) < mySeq
    ).length;
    const hardwareAhead = computeHardwareAheadForEntry(myEntry, mergedStation);
    const vehiclesAhead = hardwareAhead + appVehiclesAhead;

    const candidateBays = (mergedStation && mergedStation.bays ? mergedStation.bays : [])
      .map((bay, idx) => {
        const bayKey = normalizeBayId(bay.id, idx);
        return {
          bayKey,
          hardwareStatus: bay.hardwareStatus || bay.status,
          session: freshBaySessions[bayKey] || null
        };
      })
      .filter(
        (b) =>
          b.hardwareStatus === "Available" &&
          (!b.session ||
            b.session.status === "idle" ||
            b.session.status === "awaiting_vehicle_exit")
      );

    if (candidateBays.length === 0 || vehiclesAhead >= candidateBays.length) {
      throw new Error(
        candidateBays.length === 0
          ? "No charging bay is currently available."
          : `Cannot start charging yet — there ${vehiclesAhead === 1 ? "is 1 vehicle" : `are ${vehiclesAhead} vehicles`} ahead of you for ${candidateBays.length} available bay(s).`
      );
    }

    let claimedBayKey = null;
    for (const candidate of candidateBays) {
      const bayRef = db.ref(`voltqueue/${normalizedId}/bay_sessions/${candidate.bayKey}`);
      const bayTx = await bayRef.transaction((current) => {
        if (
          current &&
          (current.status === "charging" ||
            (current.status === "awaiting_vehicle_exit" && candidate.hardwareStatus !== "Available"))
        ) {
          return; // Abort: bay already claimed or awaiting physical exit
        }
        return {
          bayId: candidate.bayKey,
          status: "charging",
          entryId,
          uid,
          vehicle: myEntry.vehicle || "EV",
          startedAt: firebase.database.ServerValue.TIMESTAMP,
          completedAt: null,
          updatedAt: firebase.database.ServerValue.TIMESTAMP
        };
      });

      if (bayTx.committed) {
        claimedBayKey = candidate.bayKey;
        break;
      }
    }

    if (!claimedBayKey) {
      throw new Error("Both charging bays are currently occupied or claimed by another user.");
    }

    const entryRef = db.ref(`voltqueue/${normalizedId}/queue_entries/${entryId}`);
    const activeRef = getUserActiveQueueRef(normalizedId, uid);

    try {
      const entryTx = await entryRef.transaction((current) => {
        if (!current || current.uid !== uid || current.status !== "waiting") {
          return; // Abort
        }
        return {
          ...current,
          status: "charging",
          bayId: claimedBayKey,
          startedAt: firebase.database.ServerValue.TIMESTAMP,
          updatedAt: firebase.database.ServerValue.TIMESTAMP
        };
      });

      if (!entryTx.committed) {
        throw new Error("Queue entry could not be moved to charging.");
      }

      const updatedEntry = entryTx.snapshot.val();
      await activeRef.set({
        entryId,
        stationId: normalizedId,
        status: "charging",
        bayId: claimedBayKey,
        sequence: updatedEntry.sequence,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      });

      return { bayId: claimedBayKey, entry: updatedEntry };
    } catch (err) {
      // Roll back claimed bay if queue entry transition failed
      try {
        await db.ref(`voltqueue/${normalizedId}/bay_sessions/${claimedBayKey}`).transaction((current) => {
          if (current && current.uid === uid && current.entryId === entryId) {
            return {
              bayId: claimedBayKey,
              status: "idle",
              entryId: null,
              uid: null,
              vehicle: null,
              startedAt: null,
              completedAt: null,
              updatedAt: firebase.database.ServerValue.TIMESTAMP
            };
          }
          return;
        });
      } catch {
        // Ignore rollback errors
      }
      throw err;
    }
  }

  /**
   * Automatically detect bay availability and atomically promote the earliest
   * valid waiting entry (smallest permanent FIFO sequence) to CHARGING.
   * Respects Firebase security rules by letting the #1 waiting UID claim atomically.
   */
  async function promoteNextWaitingUser(stationId = "station_01", mergedStation, baySessionsMap = {}) {
    if (!db || !auth || !auth.currentUser || !mergedStation) {
      return { promoted: false, reason: "not_ready" };
    }

    const normalizedId = normalizeStationId(stationId);
    const uid = auth.currentUser.uid;
    const entriesRef = getQueueEntriesRef(normalizedId);
    const baySessionsRef = getBaySessionsRef(normalizedId);

    const [entriesSnap, baySessionsSnap] = await Promise.all([
      entriesRef.once("value"),
      baySessionsRef ? baySessionsRef.once("value") : Promise.resolve(null)
    ]);

    const entriesMap = entriesSnap.val() || {};
    const freshBaySessions = (baySessionsSnap && baySessionsSnap.val()) || baySessionsMap || {};
    const waitingEntries = sortWaitingEntries(entriesMap);

    if (waitingEntries.length === 0) {
      return { promoted: false, reason: "empty_queue" };
    }

    const availableBays = (mergedStation.bays || [])
      .map((bay, idx) => {
        const bayKey = normalizeBayId(bay.id, idx);
        return {
          bayKey,
          hardwareStatus: bay.hardwareStatus || bay.status,
          session: freshBaySessions[bayKey] || null
        };
      })
      .filter(
        (b) =>
          b.hardwareStatus === "Available" &&
          (!b.session ||
            b.session.status === "idle" ||
            b.session.status === "awaiting_vehicle_exit")
      );

    if (availableBays.length === 0) {
      return { promoted: false, reason: "no_available_bay" };
    }

    const earliestEntry = waitingEntries[0];
    if (earliestEntry.uid !== uid) {
      return {
        promoted: false,
        reason: "not_earliest_user",
        earliestEntryId: earliestEntry.entryId,
        earliestSequence: getFifoSequenceKey(earliestEntry)
      };
    }

    const hardwareAhead = computeHardwareAheadForEntry(earliestEntry, mergedStation);
    if (hardwareAhead > 0) {
      return {
        promoted: false,
        reason: "hardware_vehicle_ahead",
        hardwareAhead
      };
    }

    const res = await startChargingSession(
      normalizedId,
      earliestEntry.entryId,
      mergedStation,
      freshBaySessions
    );
    return {
      promoted: true,
      bayId: res.bayId,
      entry: res.entry
    };
  }

  /**
   * Complete the user's charging session, record completedAt, and release the
   * assigned bay in bay_sessions ONLY if hardware sensor verifies bay is EMPTY.
   * Never overwrites voltqueue/{stationId}/current.
   */
  async function completeChargingSession(stationId = "station_01", entryId, assignedBayId = null) {
    if (!db || !auth || !auth.currentUser) {
      throw new Error("Please sign in to complete charging.");
    }
    if (!entryId) {
      throw new Error("No active charging entry found.");
    }

    const normalizedId = normalizeStationId(stationId);
    const uid = auth.currentUser.uid;
    const entryRef = db.ref(`voltqueue/${normalizedId}/queue_entries/${entryId}`);
    const activeRef = getUserActiveQueueRef(normalizedId, uid);

    const entryTx = await entryRef.transaction((current) => {
      if (!current || current.uid !== uid || current.status !== "charging") {
        return; // Abort
      }
      return {
        ...current,
        status: "completed",
        completedAt: firebase.database.ServerValue.TIMESTAMP,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      };
    });

    if (!entryTx.committed) {
      throw new Error("Charging session could not be completed (status already changed).");
    }

    const updatedEntry = entryTx.snapshot.val();
    const bayKey = assignedBayId || updatedEntry.bayId || null;

    await activeRef.set({
      entryId,
      stationId: normalizedId,
      status: "completed",
      bayId: bayKey,
      sequence: updatedEntry.sequence,
      completedAt: firebase.database.ServerValue.TIMESTAMP,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    });

    let sensorCleared = false;
    if (bayKey) {
      let rawSensorStatus = "";
      try {
        const sensorSnap = await db.ref(`voltqueue/${normalizedId}/current/${bayKey}/status`).once("value");
        rawSensorStatus = String(sensorSnap.val() || "").trim().toUpperCase();
        sensorCleared = isBaySensorEmptyStatus(rawSensorStatus);
      } catch {
        sensorCleared = false;
      }

      const canWriteIdleByRule = rawSensorStatus === "EMPTY";
      const nextBayStatus = canWriteIdleByRule ? "idle" : "awaiting_vehicle_exit";
      const bayRef = db.ref(`voltqueue/${normalizedId}/bay_sessions/${bayKey}`);

      await bayRef.transaction((current) => {
        if (current && current.uid && current.uid !== uid) {
          return; // Do not touch another user's session
        }
        return {
          bayId: bayKey,
          status: nextBayStatus,
          entryId: canWriteIdleByRule ? null : entryId,
          uid: null,
          vehicle: null,
          startedAt: current ? current.startedAt || null : null,
          completedAt: firebase.database.ServerValue.TIMESTAMP,
          updatedAt: firebase.database.ServerValue.TIMESTAMP
        };
      });
    }

    return { entry: updatedEntry, bayId: bayKey, sensorCleared };
  }

  /**
   * Cancel/leave the waiting queue for the current user.
   */
  async function leaveStationQueue(stationId = "station_01", entryId) {
    if (!db || !auth || !auth.currentUser) {
      throw new Error("Please sign in to leave the queue.");
    }
    if (!entryId) {
      throw new Error("No active queue entry found.");
    }

    const normalizedId = normalizeStationId(stationId);
    const uid = auth.currentUser.uid;
    const entryRef = db.ref(`voltqueue/${normalizedId}/queue_entries/${entryId}`);
    const activeRef = getUserActiveQueueRef(normalizedId, uid);

    const tx = await entryRef.transaction((current) => {
      if (!current || current.uid !== uid || current.status !== "waiting") {
        return; // Only waiting entries can leave queue
      }
      return {
        ...current,
        status: "cancelled",
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      };
    });

    if (!tx.committed) {
      throw new Error("Queue entry could not be cancelled.");
    }

    await activeRef.remove();
    return tx.snapshot.val();
  }

  /**
   * Real-time Firebase RTDB listener for the shared station queue.
   * Fires immediately across all connected users whenever any entry changes.
   */
  function subscribeToStationQueue(stationId = "station_01", onQueueUpdate, onError) {
    if (!db || !auth || !auth.currentUser) {
      console.warn("[VoltQueue Debug] subscribeToStationQueue skipped (no active Firebase auth):", {
        stationId,
        hasDb: Boolean(db),
        hasAuth: Boolean(auth),
        currentUid: auth && auth.currentUser ? auth.currentUser.uid : null
      });
      return null;
    }

    const normalizedId = normalizeStationId(stationId);
    const entriesRef = getQueueEntriesRef(normalizedId);
    const handleSnapshot = (snapshot) => {
      const rawEntries = snapshot.val() || {};
      const entryCount = Object.keys(rawEntries).length;
      const waitingEntries = sortWaitingEntries(rawEntries);
      console.log("[VoltQueue Debug] Stages 1-5 (Firebase queue_entries snapshot):", {
        firebaseStationId: normalizedId,
        rtdbPath: `voltqueue/${normalizedId}/queue_entries`,
        rawQueueEntries: rawEntries,
        receivedEntryCount: entryCount,
        waitingEntriesFiltered: waitingEntries,
        finalCalculatedWaitingCount: waitingEntries.length
      });
      onQueueUpdate(rawEntries);
    };

    entriesRef.on("value", handleSnapshot, (error) => {
      console.error("Firebase queue listener error:", error);
      if (typeof onError === "function") onError(error);
    });

    return () => {
      entriesRef.off("value", handleSnapshot);
    };
  }

  /**
   * Real-time Firebase RTDB listener for charging bay software sessions.
   */
  function subscribeToBaySessions(stationId = "station_01", onBaySessionsUpdate, onError) {
    if (!db || !auth || !auth.currentUser) {
      return null;
    }

    const baySessionsRef = getBaySessionsRef(stationId);
    const handleSnapshot = (snapshot) => {
      onBaySessionsUpdate(snapshot.val() || {});
    };

    baySessionsRef.on("value", handleSnapshot, (error) => {
      console.error("Firebase bay sessions listener error:", error);
      if (typeof onError === "function") onError(error);
    });

    return () => {
      baySessionsRef.off("value", handleSnapshot);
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
    hasActiveAuthSession,
    getAuth,
    loadStationState,
    subscribeToSensors,
    mergeStationBayStates,
    syncClearedAwaitingBays,
    sortWaitingEntries,
    getFifoSequenceKey,
    getWaitingQueueCount,
    computePersonalQueueState,
    joinStationQueue,
    startChargingSession,
    promoteNextWaitingUser,
    completeChargingSession,
    leaveStationQueue,
    subscribeToStationQueue,
    subscribeToBaySessions,
    login,
    signup,
    logout,
    onAuthStateChanged,
    saveProfilePreferences
  };
})();