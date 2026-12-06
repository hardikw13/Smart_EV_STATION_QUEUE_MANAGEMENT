/**
 * app.js
 * ---------------------------------------------------------
 * Frontend UI controller for VoltQueue.
 *
 * Responsibilities:
 *   - Initial Login / Sign Up / Explore as Guest flow
 *   - Navigation between Dashboard, Nearby Stations, and Profile
 *   - Rendering 2 charging bays (Bay 1 & Bay 2), sensor queue count,
 *     and simple estimated wait time from QueueModel
 *   - Browser geolocation permission prompt on Nearby Stations
 *   - Interactive demo fallback map & station selection
 *
 * Data & sensor fetching is separated into firebase_service.js.
 * Wait-time math is separated into queue_model.js.
 */

(function () {
  const STORAGE_USER_KEY = "voltqueue_demo_user";
  const STORAGE_GUEST_KEY = "voltqueue_guest_mode";
  const STORAGE_CAR_SESSION_KEY = "voltqueue_selected_car_session";
  const STORAGE_USER_CAR_PREFIX = "voltqueue_user_car_";

  let leafletMap = null;
  let leafletLayerGroup = null;
  let leafletMarkersById = {};
  let activeSensorUnsubscribe = null;
  let activeQueueUnsubscribe = null;
  let activeBaySessionsUnsubscribe = null;
  let activeQueueStationId = null;

  const state = {
    meta: {
      dataSource: "demo",
      isDemo: true,
      firebaseConfigured: false,
      iotConnected: false,
      mapConfigured: false,
      lastUpdated: "--"
    },
    stations: [],
    selectedStationId: "stn-1",
    queueEntries: {},
    baySessions: {},
    personalQueue: null,
    activeSection: "auth",
    user: loadSavedUser(),
    isGuest: loadGuestMode(),
    signupSelectedCar: null,
    isChangingCar: false,
    carSession: loadCarSession(),
    location: {
      status: "idle", // idle | requesting | granted | denied | unsupported
      coords: null,
      message: "Choose Nearby Station or enter Journey Start & End to search for our ESP32 charging station."
    },
    search: {
      hasSearched: false,
      mode: null, // "nearby" | "journey"
      nearbyQuery: "",
      start: "",
      end: "",
      nearbyCoords: null,
      startCoords: null,
      endCoords: null,
      routeInfo: null,
      routeStations: [],
      selectedResultId: null
    }
  };

  let isAuthSubmitting = false;

  // ==================== INITIALIZATION ====================
  document.addEventListener("DOMContentLoaded", () => {
    bindNavigation();
    bindAuthHandlers();
    bindStationHandlers();
    bindCarEstimatorHandlers();
    bindPersonalQueueHandlers();
    bindModalHandlers();

    // User flow: after login/guest, open station search + map directly
    if (state.user || state.isGuest) {
      state.activeSection = "stations";
    } else {
      state.activeSection = "auth";
    }

    // Keep UI synced with Firebase Auth session state and RTDB listeners
    window.FirebaseSensorService.onAuthStateChanged((fbUser) => {
      if (isAuthSubmitting) return;

      if (fbUser) {
        saveUser(fbUser);
        hydrateSelectedCarFromUser(fbUser);
        if (state.activeSection === "auth") {
          switchSection("stations");
        }
        startRealtimeSubscriptions(true);
        loadAppState(true);
        renderDashboard();
        renderProfileSection();
      } else {
        stopRealtimeSubscriptions();
        if (!state.isGuest && state.user) {
          saveUser(null);
          if (state.activeSection !== "auth") {
            switchSection("auth");
          }
        }
        loadAppState(true);
        renderDashboard();
        renderProfileSection();
      }
    });

    if (state.user) {
      hydrateSelectedCarFromUser(state.user);
    }

    if (
      window.FirebaseSensorService &&
      typeof window.FirebaseSensorService.hasActiveAuthSession === "function" &&
      window.FirebaseSensorService.hasActiveAuthSession()
    ) {
      startRealtimeSubscriptions(true);
    }
    loadAppState();
    // Polling fallback when Firebase realtime subscription is not active
    setInterval(() => {
      if (!document.hidden && !activeSensorUnsubscribe) {
        loadAppState();
      }
    }, 3000);
  });

  function loadSavedUser() {
    try {
      const raw = localStorage.getItem(STORAGE_USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function loadGuestMode() {
    try {
      return sessionStorage.getItem(STORAGE_GUEST_KEY) === "true";
    } catch {
      return false;
    }
  }

  function saveUser(user) {
    state.user = user;
    if (user) {
      localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(user));
      setGuestMode(false);
    } else {
      localStorage.removeItem(STORAGE_USER_KEY);
    }
  }

  function setGuestMode(enabled) {
    state.isGuest = Boolean(enabled);
    try {
      if (state.isGuest) {
        sessionStorage.setItem(STORAGE_GUEST_KEY, "true");
      } else {
        sessionStorage.removeItem(STORAGE_GUEST_KEY);
      }
    } catch {
      // Ignore sessionStorage errors
    }
  }

  function loadCarSession() {
    try {
      const raw = sessionStorage.getItem(STORAGE_CAR_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          selectedCar: parsed.selectedCar || null,
          chargerType: parsed.chargerType || "AC",
          chargerPowerKw: parsed.chargerPowerKw != null ? parsed.chargerPowerKw : null,
          currentSoc: parsed.currentSoc != null ? parsed.currentSoc : "",
          targetSoc: parsed.targetSoc != null ? parsed.targetSoc : "",
          chargingEstimate: parsed.chargingEstimate || null
        };
      }
    } catch {
      // Ignore sessionStorage errors
    }
    return {
      selectedCar: null,
      chargerType: "AC",
      chargerPowerKw: null,
      currentSoc: "",
      targetSoc: "",
      chargingEstimate: null
    };
  }

  function saveCarSession() {
    try {
      sessionStorage.setItem(STORAGE_CAR_SESSION_KEY, JSON.stringify(state.carSession));
    } catch {
      // Ignore sessionStorage errors
    }
  }

  function getUserCarStorageKey(user) {
    if (!user) return null;
    const identity = user.uid || user.email;
    return identity ? `${STORAGE_USER_CAR_PREFIX}${identity}` : null;
  }

  function saveUserCarRecord(user, car) {
    const key = getUserCarStorageKey(user);
    if (!key || !car) return;
    try {
      localStorage.setItem(key, JSON.stringify(car));
    } catch {
      // Ignore localStorage errors
    }
  }

  function loadUserCarRecord(user) {
    const key = getUserCarStorageKey(user);
    if (!key) return null;
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async function hydrateSelectedCarFromUser(user) {
    if (!user || state.carSession.selectedCar) return;

    const savedCar = loadUserCarRecord(user);
    if (savedCar && savedCar.manufacturer && savedCar.model) {
      state.carSession.selectedCar = savedCar;
      state.isChangingCar = false;
      recomputeChargingIfReady();
      saveCarSession();
      renderCarEstimator();
      renderDashboard();
      return;
    }

    const rawVehicle = (user.vehicle || "").trim();
    if (!rawVehicle || rawVehicle === "EV Vehicle" || rawVehicle === "EV Hatchback") {
      return;
    }

    const searchTerm = rawVehicle.replace(/\([^)]*\)/g, "").trim();
    if (!searchTerm) return;

    try {
      const data = await window.EVApi.searchCars(searchTerm);
      const cars = deduplicateCars(data.cars || []);
      if (cars.length === 0) return;

      const matched =
        cars.find((c) => {
          const full = `${c.manufacturer} ${c.model}${c.variant ? ` (${c.variant})` : ""}`;
          return full.toLowerCase() === rawVehicle.toLowerCase();
        }) || cars[0];

      const resolvedCar = {
        carId: matched.carId,
        manufacturer: matched.manufacturer,
        model: matched.model,
        variant: matched.variant || "",
        batteryCapacityKwh: matched.batteryCapacityKwh,
        isManual: false
      };

      state.carSession.selectedCar = resolvedCar;
      state.isChangingCar = false;
      saveUserCarRecord(user, resolvedCar);
      recomputeChargingIfReady();
      saveCarSession();
      renderCarEstimator();
      renderDashboard();
    } catch {
      // Ignore catalog lookup error during hydration; user can still select manually
    }
  }


  let isLoadingAppState = false;
  let hasRealtimeSensorData = false;
  let isJoiningQueue = false;
  let isAutoPromoting = false;
  let lastAutoPromoteKey = "";
  let lastObservedAvailableBays = null;

  async function loadAppState(forceRefresh = false) {
    if (isLoadingAppState) return;

    isLoadingAppState = true;

    try {
      const data = await window.FirebaseSensorService.loadStationState();

      if (!data) {
        throw new Error("No station data received");
      }

      if (hasRealtimeSensorData && !forceRefresh) {
        return;
      }

      state.meta = data.meta || state.meta;

      state.stations = Array.isArray(data.stations)
        ? data.stations
        : [];

      if (
        !state.stations.some(
          (s) => s.id === state.selectedStationId
        ) &&
        state.stations.length > 0
      ) {
        state.selectedStationId = state.stations[0].id;
      }

      const activeStation = getSelectedStation();
      if (activeStation) {
        syncQueueSubscription(activeStation.id);
      }

      renderAll();

    } catch (error) {
      console.error("Station data loading failed:", error);
    } finally {
      isLoadingAppState = false;
    }
  }

  function stopRealtimeSubscriptions() {
    if (activeSensorUnsubscribe) {
      activeSensorUnsubscribe();
      activeSensorUnsubscribe = null;
    }
    if (activeQueueUnsubscribe) {
      activeQueueUnsubscribe();
      activeQueueUnsubscribe = null;
    }
    if (activeBaySessionsUnsubscribe) {
      activeBaySessionsUnsubscribe();
      activeBaySessionsUnsubscribe = null;
    }
    activeQueueStationId = null;
    hasRealtimeSensorData = false;
    isAutoPromoting = false;
    lastAutoPromoteKey = "";
    lastObservedAvailableBays = null;
    state.queueEntries = {};
    state.baySessions = {};
  }

  function startRealtimeSubscriptions(forceRestart = false) {
    if (
      !window.FirebaseSensorService ||
      typeof window.FirebaseSensorService.isFirebaseConfigured !== "function" ||
      !window.FirebaseSensorService.isFirebaseConfigured()
    ) {
      return;
    }
    if (
      typeof window.FirebaseSensorService.hasActiveAuthSession === "function" &&
      !window.FirebaseSensorService.hasActiveAuthSession()
    ) {
      return;
    }
    if (forceRestart) {
      stopRealtimeSubscriptions();
    } else if (activeSensorUnsubscribe && activeQueueUnsubscribe) {
      return;
    }

    if (activeSensorUnsubscribe) {
      activeSensorUnsubscribe();
      activeSensorUnsubscribe = null;
    }
    activeSensorUnsubscribe = window.FirebaseSensorService.subscribeToSensors(
      (data) => {
        if (!data || !Array.isArray(data.stations) || data.stations.length === 0) return;
        hasRealtimeSensorData = true;
        state.meta = data.meta || state.meta;
        state.stations = data.stations;
        if (!state.stations.some((s) => s.id === state.selectedStationId)) {
          state.selectedStationId = state.stations[0].id;
        }
        const selected = getSelectedStation();
        if (selected) {
          syncQueueSubscription(selected.id);
        }
        renderDataSourceBanner();
        renderDashboard();
        renderStationsSection();
        renderProfileSection();
      },
      () => {
        activeSensorUnsubscribe = null;
      }
    );

    syncQueueSubscription("station_01", forceRestart);
  }

  function syncQueueSubscription(stationId, forceRestart = false) {
    if (
      window.FirebaseSensorService &&
      typeof window.FirebaseSensorService.hasActiveAuthSession === "function" &&
      !window.FirebaseSensorService.hasActiveAuthSession()
    ) {
      console.log("[VoltQueue Debug] syncQueueSubscription skipped: no active Firebase Auth session", {
        stationId,
        stateUserUid: state.user && state.user.uid ? state.user.uid : null
      });
      return;
    }
    const normalizedId = !stationId || stationId === "stn-1" ? "station_01" : stationId;
    if (!forceRestart && activeQueueStationId === normalizedId && activeQueueUnsubscribe) {
      return;
    }
    if (activeQueueUnsubscribe) {
      activeQueueUnsubscribe();
      activeQueueUnsubscribe = null;
    }
    if (activeBaySessionsUnsubscribe) {
      activeBaySessionsUnsubscribe();
      activeBaySessionsUnsubscribe = null;
    }
    activeQueueStationId = normalizedId;
    console.log("[VoltQueue Debug] Stage 1 (Subscribing to station queue):", {
      requestedStationId: stationId,
      normalizedStationId: normalizedId,
      forceRestart
    });

    if (
      window.FirebaseSensorService &&
      typeof window.FirebaseSensorService.subscribeToStationQueue === "function"
    ) {
      activeQueueUnsubscribe = window.FirebaseSensorService.subscribeToStationQueue(
        normalizedId,
        (entriesMap) => {
          state.queueEntries = entriesMap || {};
          console.log("[VoltQueue Debug] Listener callback executing in app.js:", {
            firebaseStationId: normalizedId,
            receivedEntryCount: Object.keys(state.queueEntries).length
          });
          renderDashboard();
          renderStationsSection();
        },
        () => {
          activeQueueUnsubscribe = null;
          activeQueueStationId = null;
        }
      );
    }

    if (
      window.FirebaseSensorService &&
      typeof window.FirebaseSensorService.subscribeToBaySessions === "function"
    ) {
      activeBaySessionsUnsubscribe = window.FirebaseSensorService.subscribeToBaySessions(
        normalizedId,
        (baySessionsMap) => {
          state.baySessions = baySessionsMap || {};
          const currentStn = getSelectedStation();
          if (currentStn && typeof window.FirebaseSensorService.syncClearedAwaitingBays === "function") {
            const merged = window.FirebaseSensorService.mergeStationBayStates(
              currentStn,
              state.baySessions,
              state.user && state.user.uid
            );
            window.FirebaseSensorService.syncClearedAwaitingBays(
              normalizedId,
              merged,
              state.baySessions
            );
          }
          renderDashboard();
          renderStationsSection();
        },
        () => {
          activeBaySessionsUnsubscribe = null;
        }
      );
    }
  }


  function getSelectedStation() {
    return state.stations.find((s) => s.id === state.selectedStationId) || state.stations[0];
  }

  function getModelStation() {
    const base =
      state.stations.find((s) => s.isModelStation || s.id === "stn-1") ||
      state.stations[0] ||
      null;
    if (!base) return null;

    const currentUid = state.user && state.user.uid ? state.user.uid : null;
    const merged = window.FirebaseSensorService.mergeStationBayStates(
      base,
      state.baySessions,
      currentUid
    );
    const pq = window.FirebaseSensorService.computePersonalQueueState(
      state.queueEntries,
      currentUid,
      merged,
      state.carSession.chargingEstimate
    );
    const queueCount =
      state.meta && state.meta.dataSource === "firebase"
        ? pq.totalWaitingCount
        : merged.queueCount;
    const waitInfo = window.QueueModel.estimateWaitTime({
      availableBays: merged.availableBays,
      queueCount,
      arrivalRate: merged.arrivalRate,
      serviceRate: merged.serviceRate
    });

    return {
      ...merged,
      queueCount,
      waitMinutes: waitInfo.waitMinutes,
      waitLabel: waitInfo.waitLabel
    };
  }

  function getSearchedStations() {
    if (!state.search.hasSearched) return [];
    const modelStation = getModelStation();
    const list = modelStation ? [modelStation] : [];
    if (state.search.mode === "journey" && Array.isArray(state.search.routeStations)) {
      return list.concat(state.search.routeStations);
    }
    return list;
  }

  function isAppEntered() {
    return Boolean(state.user || state.isGuest);
  }

  // ==================== NAVIGATION ====================
  function bindNavigation() {
    const navToggle = document.getElementById("navToggle");
    const navLinks = document.getElementById("navLinks");

    navToggle.addEventListener("click", () => {
      const isOpen = navLinks.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", String(isOpen));
    });

    document.getElementById("brandLink").addEventListener("click", (e) => {
      e.preventDefault();
      if (isAppEntered()) {
        switchSection("stations");
      } else {
        switchSection("auth");
      }
    });

    document.querySelectorAll("[data-section]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        const target = el.getAttribute("data-section");
        if (!isAppEntered() && target !== "auth") {
          switchSection("auth");
          showToast("Please sign in or choose Explore as Guest");
          return;
        }
        switchSection(target);
        navLinks.classList.remove("open");
        navToggle.setAttribute("aria-expanded", "false");
      });
    });

    document.getElementById("refreshBtn").addEventListener("click", async () => {
      await loadAppState();
      showToast("Station status refreshed");
    });
  }

  function switchSection(sectionName) {
    state.activeSection = sectionName;

    document.querySelectorAll(".page-section").forEach((sec) => {
      sec.classList.remove("active");
    });
    const activeEl = document.getElementById(`section-${sectionName}`);
    if (activeEl) {
      activeEl.classList.add("active");
    }

    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-section") === sectionName);
    });

    updateHeaderVisibility();

    // Ask for browser location permission when the user opens Nearby Stations
    if (sectionName === "stations") {
      renderFallbackMap();
      if (state.location.status === "idle") {
        requestUserLocation();
      }
      setTimeout(() => {
        if (leafletMap) leafletMap.invalidateSize();
      }, 100);
    }
  }

  function updateHeaderVisibility() {
    const entered = isAppEntered();
    const showChrome = entered && state.activeSection !== "auth";

    document.getElementById("navLinks").classList.toggle("hidden", !showChrome);
    document.getElementById("navToggle").classList.toggle("hidden", !showChrome);
    document.getElementById("dataSourceBanner").classList.toggle("hidden", !showChrome);
  }

  // ==================== RENDERING ====================
  function renderAll() {
    switchSection(state.activeSection);
    renderDataSourceBanner();
    renderDashboard();
    renderCarEstimator();
    renderStationsSection();
    renderProfileSection();
  }

  function renderDataSourceBanner() {
    const banner = document.getElementById("dataSourceBanner");
    const dot = document.getElementById("sourceDot");
    const label = document.getElementById("sourceLabel");
    const syncText = document.getElementById("lastSyncText");

    const isLive = Boolean(state.meta.iotConnected && !state.meta.isDemo);

    if (isLive) {
      banner.classList.add("live-iot");
      dot.className = "dot-indicator live";
      label.innerHTML =
        "<strong>LIVE ESP32 DATA:</strong> Receiving real sensor updates.";
    } else {
      banner.classList.remove("live-iot");
      dot.className = "dot-indicator sample";
      label.innerHTML =
        "<strong>DEMO DATA:</strong> Showing sample ESP32 model values until live ESP32 / Firebase is connected.";
    }

    syncText.textContent = `Last updated: ${state.meta.lastUpdated || "--"}`;
  }

  function renderDashboard() {
    const rawStation = getSelectedStation();
    if (!rawStation) return;

    syncQueueSubscription(rawStation.id);

    const currentUid = state.user && state.user.uid ? state.user.uid : null;
    const station = window.FirebaseSensorService.mergeStationBayStates(
      rawStation,
      state.baySessions,
      currentUid
    );

    if (typeof window.FirebaseSensorService.syncClearedAwaitingBays === "function") {
      window.FirebaseSensorService.syncClearedAwaitingBays(
        station.id,
        station,
        state.baySessions
      );
    }

    const isDemo = Boolean(state.meta.isDemo || station.isDemo);
    const titleEl2 = document.getElementById("dashboardStationTitle");
    const demoBadgeEl = document.getElementById("dashboardDemoBadge");
    const subEl = document.getElementById("dashboardStationSubtitle");
    if (titleEl2) titleEl2.textContent = station.name;
    if (demoBadgeEl) demoBadgeEl.classList.toggle("hidden", !isDemo);
    if (subEl) subEl.textContent = `${station.totalBays} Charging Bays • Last updated: ${state.meta.lastUpdated || "--"}`;

    const personalQueue = window.FirebaseSensorService.computePersonalQueueState(
      state.queueEntries,
      currentUid,
      station,
      state.carSession.chargingEstimate
    );
    state.personalQueue = personalQueue;

    triggerAutoPromotionIfEligible(station, personalQueue, currentUid);

    const sessionTimes = window.QueueModel.estimateSessionTimes({
      availableBays: station.availableBays,
      queueCount: personalQueue.status === "waiting" ? personalQueue.vehiclesAhead : 0,
      arrivalRate: station.arrivalRate,
      stationServiceRate: station.serviceRate,
      chargingEstimate: state.carSession.chargingEstimate
    });

    const hasBackendWait =
      hybridPredictionState &&
      hybridPredictionState.lastData &&
      hybridPredictionState.lastData.final_wait_minutes != null;
    const backendWaitMinutes = hasBackendWait
      ? Number(hybridPredictionState.lastData.final_wait_minutes)
      : null;

    if (personalQueue.status === "waiting") {
      if (backendWaitMinutes != null) {
        sessionTimes.waitingMinutes = backendWaitMinutes;
        sessionTimes.waitingLabel = formatHybridDecimalMinutes(backendWaitMinutes);
      } else {
        sessionTimes.waitingMinutes = personalQueue.waitMinutes;
        sessionTimes.waitingLabel = formatHybridDecimalMinutes(personalQueue.waitMinutes);
      }
      sessionTimes.totalMinutes =
        sessionTimes.waitingMinutes + (sessionTimes.chargingMinutes || 0);
      sessionTimes.totalLabel = state.carSession.chargingEstimate
        ? formatHybridDecimalMinutes(sessionTimes.totalMinutes)
        : sessionTimes.waitingLabel;
    } else if (personalQueue.status === "charging") {
      sessionTimes.waitingMinutes = 0;
      sessionTimes.waitingLabel = "0 min (Charging)";
      sessionTimes.totalMinutes = sessionTimes.chargingMinutes || 0;
      sessionTimes.totalLabel = state.carSession.chargingEstimate
        ? formatHybridDecimalMinutes(sessionTimes.totalMinutes)
        : "0 min";
    } else if (backendWaitMinutes != null) {
      sessionTimes.waitingMinutes = backendWaitMinutes;
      sessionTimes.waitingLabel = formatHybridDecimalMinutes(backendWaitMinutes);
      sessionTimes.totalMinutes =
        backendWaitMinutes + (sessionTimes.chargingMinutes || 0);
      sessionTimes.totalLabel = state.carSession.chargingEstimate
        ? formatHybridDecimalMinutes(sessionTimes.totalMinutes)
        : sessionTimes.waitingLabel;
    }

    const kpiAvailEl = document.getElementById("kpiAvailable");
    const kpiOccEl = document.getElementById("kpiOccupied");
    const kpiQCountEl = document.getElementById("kpiQueueCount");
    const kpiBefore = kpiQCountEl ? kpiQCountEl.textContent : null;
    if (kpiAvailEl) kpiAvailEl.textContent = `${station.availableBays} / ${station.totalBays}`;
    if (kpiOccEl) kpiOccEl.textContent = `${station.occupiedBays} / ${station.totalBays}`;

    const kpiQueueLabel = document.getElementById("kpiQueueLabel");
    const kpiWaitLabel = document.getElementById("kpiWaitLabel");
    const displayQueueCount =
      personalQueue.status === "waiting"
        ? Number(personalQueue.vehiclesAhead || 0)
        : personalQueue.status === "charging"
          ? 0
          : Number(personalQueue.totalWaitingCount || 0);
    if (kpiQueueLabel) {
      kpiQueueLabel.textContent =
        personalQueue.status === "waiting" ? "Queue Ahead of You" : "Total Waiting Queue";
    }
    if (kpiQCountEl) kpiQCountEl.textContent = String(displayQueueCount);
    const kpiAfter = kpiQCountEl ? kpiQCountEl.textContent : null;
    if (kpiWaitLabel) kpiWaitLabel.textContent = "Your Est. Wait Time";

    console.log("[VoltQueue Debug] Stages 6-7 (renderDashboard KPI update):", {
      firebaseStationId: station.id,
      hardwareQueueCount: station.queueCount,
      rawEntryCount: Object.keys(state.queueEntries || {}).length,
      waitingCountCalculated: displayQueueCount,
      personalQueueStatus: personalQueue.status,
      personalQueuePosition: personalQueue.queuePosition,
      personalSequence: personalQueue.sequence || null,
      dashboardValueBeforeUpdate: kpiBefore,
      dashboardValueAfterUpdate: kpiAfter
    });

    const effectiveStationQueueCount =
      personalQueue && personalQueue.status === "waiting"
        ? Number(personalQueue.vehiclesAhead || 0)
        : Number(personalQueue.totalWaitingCount || 0);
    const stationFallbackMm2 = window.QueueModel.estimatePersonalWaitTime({
      vehiclesAhead: effectiveStationQueueCount,
      availableBays: station.availableBays,
      occupiedBays: station.occupiedBays,
      arrivalRate: station.arrivalRate,
      serviceRate: station.serviceRate
    });
    const unifiedStationWaitLabel =
      backendWaitMinutes != null
        ? formatHybridDecimalMinutes(backendWaitMinutes)
        : formatHybridDecimalMinutes(stationFallbackMm2.waitMinutes);

    const kpiWaitEl = document.getElementById("kpiWaitTime");
    const sumQueueEl = document.getElementById("summaryQueueCount");
    const sumWaitEl = document.getElementById("summaryWaitLabel");

    if (personalQueue.status === "waiting") {
      if (kpiWaitLabel) kpiWaitLabel.textContent = "Your Est. Wait Time";
      const waitDisplay =
        backendWaitMinutes != null
          ? formatHybridDecimalMinutes(backendWaitMinutes)
          : formatHybridDecimalMinutes(personalQueue.waitMinutes);
      if (kpiWaitEl) kpiWaitEl.textContent = waitDisplay;
      if (sumQueueEl) {
        sumQueueEl.textContent = `#${personalQueue.queuePosition} (${personalQueue.vehiclesAhead} ahead)`;
      }
      if (sumWaitEl) sumWaitEl.textContent = waitDisplay;
    } else if (personalQueue.status === "charging") {
      if (kpiWaitLabel) kpiWaitLabel.textContent = "Your Est. Wait Time";
      if (kpiWaitEl) kpiWaitEl.textContent = "Charging";
      if (sumQueueEl) sumQueueEl.textContent = "Charging";
      if (sumWaitEl) sumWaitEl.textContent = "0 min";
    } else if (personalQueue.status === "completed") {
      if (kpiWaitLabel) kpiWaitLabel.textContent = "Est. Wait Time";
      if (kpiWaitEl) kpiWaitEl.textContent = unifiedStationWaitLabel;
      if (sumQueueEl) sumQueueEl.textContent = "Completed (Last Session)";
      if (sumWaitEl) sumWaitEl.textContent = unifiedStationWaitLabel;
    } else {
      if (kpiWaitLabel) kpiWaitLabel.textContent = "Est. Wait Time";
      if (kpiWaitEl) kpiWaitEl.textContent = unifiedStationWaitLabel;
      if (sumQueueEl) sumQueueEl.textContent = currentUid ? "Not in Queue" : "Sign in to view";
      if (sumWaitEl) sumWaitEl.textContent = unifiedStationWaitLabel;
    }

    const queueMethodBadgeEl = document.getElementById("queueMethodBadge");
    if (queueMethodBadgeEl) {
      queueMethodBadgeEl.textContent = isDemo ? "Live Queue (Demo Mode)" : "Live Shared Queue";
    }

    renderPersonalQueueCard(station, personalQueue, currentUid);
    refreshHybridPrediction(station, personalQueue);

    // Render 2 Bay Cards (Bay 1 and Bay 2) showing both hardware sensor & software session state
    const baysGrid = document.getElementById("baysGrid");
    if (baysGrid) {
      baysGrid.innerHTML = "";

      station.bays.slice(0, 2).forEach((bay) => {
        const isAvail = bay.status === "Available";
        const card = document.createElement("article");
        card.className = `bay-card ${isAvail ? "available" : "occupied"}`;
        card.setAttribute("tabindex", "0");
        card.setAttribute("role", "button");
        card.setAttribute("aria-label", `${bay.name}, ${bay.status}`);

        card.innerHTML = `
          <div class="bay-top">
            <span class="bay-title">${bay.name}</span>
            <div class="header-actions">
              ${isDemo ? '<span class="badge badge-sample">DEMO</span>' : ""}
              <span class="badge ${isAvail ? "badge-available" : "badge-occupied"}">${bay.status}</span>
            </div>
          </div>
          <div class="bay-visual">
            <div>
              <div class="bay-power">${escapeHtml(bay.sessionLabel || (isAvail ? "Ready for Charging" : "Currently in Use"))}</div>
              <div class="bay-connector">${escapeHtml(bay.sensorNote || bay.sensorState || (isDemo ? "Demo sensor reading" : "Sensor reading"))}</div>
            </div>
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
            </svg>
          </div>
          <span class="bay-footer-link">View Bay Details &rarr;</span>
        `;

        card.addEventListener("click", () => openBayModal(bay, station));
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openBayModal(bay, station);
          }
        });

        baysGrid.appendChild(card);
      });
    }

    renderDashboardStationSummary(station, isDemo);
    renderSessionTimeBreakdown(station, sessionTimes, personalQueue);
  }

  function triggerAutoPromotionIfEligible(station, personalQueue, currentUid) {
    const currentAvail = station ? Number(station.availableBays || 0) : 0;
    const prevAvail = lastObservedAvailableBays;
    if (station) {
      lastObservedAvailableBays = currentAvail;
    }

    const bayBecameAvailable = prevAvail === 0 && currentAvail > 0;
    if (
      !bayBecameAvailable ||
      !currentUid ||
      !station ||
      !personalQueue ||
      personalQueue.status !== "waiting" ||
      personalQueue.queuePosition !== 1 ||
      personalQueue.vehiclesAhead !== 0 ||
      currentAvail <= 0 ||
      isAutoPromoting ||
      !window.FirebaseSensorService ||
      typeof window.FirebaseSensorService.promoteNextWaitingUser !== "function" ||
      typeof window.FirebaseSensorService.hasActiveAuthSession !== "function" ||
      !window.FirebaseSensorService.hasActiveAuthSession()
    ) {
      return;
    }

    const availBayKeys = (station.bays || [])
      .filter((b) => b.effectiveAvailable)
      .map((b) => b.bayKey || b.id)
      .join(",");
    const attemptKey = `${station.id}|${personalQueue.entryId}|${availBayKeys}`;
    if (lastAutoPromoteKey === attemptKey) {
      return;
    }

    lastAutoPromoteKey = attemptKey;
    isAutoPromoting = true;

    window.FirebaseSensorService.promoteNextWaitingUser(
      station.id,
      station,
      state.baySessions
    )
      .then((res) => {
        if (res && res.promoted && res.entry) {
          state.queueEntries = {
            ...(state.queueEntries || {}),
            [res.entry.entryId]: res.entry
          };
          if (res.bayId) {
            state.baySessions = {
              ...(state.baySessions || {}),
              [res.bayId]: {
                bayId: res.bayId,
                status: "charging",
                entryId: res.entry.entryId,
                uid: res.entry.uid,
                vehicle: res.entry.vehicle || "EV"
              }
            };
          }
          renderDashboard();
          renderStationsSection();
          const bayLabel = res.bayId === "bay1" ? "Bay 1" : res.bayId === "bay2" ? "Bay 2" : "Charging Bay";
          showToast(`${bayLabel} is available — your charging session started automatically!`);
        } else {
          setTimeout(() => {
            if (lastAutoPromoteKey === attemptKey) {
              lastAutoPromoteKey = "";
            }
          }, 1500);
        }
      })
      .catch((err) => {
        console.warn("[VoltQueue] Auto-promotion deferred:", err && err.message ? err.message : err);
        setTimeout(() => {
          if (lastAutoPromoteKey === attemptKey) {
            lastAutoPromoteKey = "";
          }
        }, 1500);
      })
      .finally(() => {
        isAutoPromoting = false;
      });
  }

  function bindPersonalQueueHandlers() {
    const joinBtn = document.getElementById("joinQueueBtn");
    const startBtn = document.getElementById("startChargingBtn");
    const completeBtn = document.getElementById("completeChargingBtn");
    const leaveBtn = document.getElementById("leaveQueueBtn");
    const guestLoginBtn = document.getElementById("guestQueueLoginBtn");

    if (joinBtn) {
      joinBtn.addEventListener("click", async () => {
        if (isJoiningQueue) return;
        const station = getSelectedStation();
        if (!station) {
          showElementError("personalQueueError", "Station data is not loaded yet.");
          return;
        }
        clearElementError("personalQueueError");

        const pq = state.personalQueue;
        if (pq && (pq.status === "waiting" || pq.status === "charging")) {
          showElementError(
            "personalQueueError",
            pq.status === "charging"
              ? "You are currently charging at this station."
              : "You are already in the waiting queue."
          );
          return;
        }

        const vehicleLabel = state.carSession.selectedCar
          ? `${state.carSession.selectedCar.manufacturer} ${state.carSession.selectedCar.model}${state.carSession.selectedCar.variant ? ` (${state.carSession.selectedCar.variant})` : ""
          }`
          : (state.user && state.user.vehicle) || "EV";

        isJoiningQueue = true;
        joinBtn.disabled = true;
        const origText = joinBtn.textContent;
        joinBtn.textContent = "Joining...";
        try {
          const queueStationId = station.id === "stn-1" ? "station_01" : station.id;
          const res = await window.FirebaseSensorService.joinStationQueue(
            queueStationId,
            vehicleLabel,
            {
              queueCount: station.queueCount,
              exitCount: station.exitCount
            }
          );
          if (res && res.entry && res.entry.entryId) {
            state.queueEntries = {
              ...(state.queueEntries || {}),
              [res.entry.entryId]: res.entry
            };
            renderDashboard();
            renderStationsSection();
          }
          showToast("Joined the shared charging queue");
        } catch (err) {
          showElementError("personalQueueError", err.message || "Unable to join queue.");
        } finally {
          isJoiningQueue = false;
          joinBtn.disabled = false;
          joinBtn.textContent = origText;
        }
      });
    }

    if (startBtn) {
      startBtn.addEventListener("click", async () => {
        const rawStation = getSelectedStation();
        const pq = state.personalQueue;
        if (!rawStation || !pq || !pq.entryId) return;
        const mergedStation = window.FirebaseSensorService.mergeStationBayStates(
          rawStation,
          state.baySessions,
          state.user && state.user.uid
        );
        clearElementError("personalQueueError");
        startBtn.disabled = true;
        const origText = startBtn.textContent;
        startBtn.textContent = "Starting...";
        try {
          const queueStationId = mergedStation.id === "stn-1" ? "station_01" : mergedStation.id;
          const res = await window.FirebaseSensorService.startChargingSession(
            queueStationId,
            pq.entryId,
            mergedStation,
            state.baySessions
          );
          if (res && res.entry && res.entry.entryId) {
            state.queueEntries = {
              ...(state.queueEntries || {}),
              [res.entry.entryId]: res.entry
            };
          }
          renderDashboard();
          renderStationsSection();
          if (window.EVApi && typeof window.EVApi.logSessionHistory === "function") {
            window.EVApi.logSessionHistory({
              session_key: `${mergedStation.id}:${res.bayId}:${pq.entryId}`,
              station_id: "station_01",
              bay_number: res.bayId === "bay1" ? 1 : 2,
              user_uid: state.user && state.user.uid ? state.user.uid : null,
              started_at_ms: Date.now(),
              status: "ACTIVE"
            }).catch(() => { });
          }
          showToast(`Charging started on ${res.bayId === "bay1" ? "Bay 1" : "Bay 2"}`);
        } catch (err) {
          showElementError("personalQueueError", err.message || "Could not start charging.");
        } finally {
          startBtn.disabled = false;
          startBtn.textContent = origText;
        }
      });
    }

    if (completeBtn) {
      completeBtn.addEventListener("click", async () => {
        const station = getSelectedStation();
        const pq = state.personalQueue;
        if (!station || !pq || !pq.entryId) return;
        clearElementError("personalQueueError");
        completeBtn.disabled = true;
        const origText = completeBtn.textContent;
        completeBtn.textContent = "Completing...";
        const completedBayId = pq.assignedBayId;
        const completedEntryId = pq.entryId;
        try {
          const res = await window.FirebaseSensorService.completeChargingSession(
            station.id,
            completedEntryId,
            completedBayId
          );
          if (window.EVApi && typeof window.EVApi.logSessionHistory === "function") {
            window.EVApi.logSessionHistory({
              session_key: `${station.id}:${completedBayId || "bay"}:${completedEntryId}`,
              station_id: "station_01",
              bay_number: completedBayId === "bay1" ? 1 : completedBayId === "bay2" ? 2 : null,
              user_uid: state.user && state.user.uid ? state.user.uid : null,
              started_at_ms: pq.startedAtMs || null,
              ended_at_ms: Date.now(),
              status: "COMPLETED"
            }).catch(() => { });
          }
          showToast(
            res.sensorCleared
              ? "Charging completed and bay released"
              : "Charging completed; bay remains occupied until vehicle exits sensor"
          );
        } catch (err) {
          showElementError("personalQueueError", err.message || "Could not complete charging.");
        } finally {
          completeBtn.disabled = false;
          completeBtn.textContent = origText;
        }
      });
    }

    if (leaveBtn) {
      leaveBtn.addEventListener("click", async () => {
        const station = getSelectedStation();
        const pq = state.personalQueue;
        if (!station || !pq || !pq.entryId) return;
        clearElementError("personalQueueError");
        leaveBtn.disabled = true;
        try {
          const updatedEntry = await window.FirebaseSensorService.leaveStationQueue(station.id, pq.entryId);
          if (updatedEntry && updatedEntry.entryId) {
            state.queueEntries = {
              ...(state.queueEntries || {}),
              [updatedEntry.entryId]: updatedEntry
            };
            renderDashboard();
            renderStationsSection();
          }
          showToast("You left the charging queue");
        } catch (err) {
          showElementError("personalQueueError", err.message || "Could not leave queue.");
        } finally {
          leaveBtn.disabled = false;
        }
      });
    }

    if (guestLoginBtn) {
      guestLoginBtn.addEventListener("click", () => {
        setGuestMode(false);
        switchSection("auth");
      });
    }
  }

  function renderPersonalQueueCard(station, pq, currentUid) {
    const badge = document.getElementById("personalQueueStatusBadge");
    const totalEl = document.getElementById("personalTotalWaiting");
    const posEl = document.getElementById("personalQueuePosition");
    const aheadEl = document.getElementById("personalVehiclesAhead");
    const waitEl = document.getElementById("personalEstimatedWait");
    const availEl = document.getElementById("personalAvailableBays");
    const statusTextEl = document.getElementById("personalQueueStatusText");
    const msgEl = document.getElementById("personalQueueMessage");

    const joinBtn = document.getElementById("joinQueueBtn");
    const startBtn = document.getElementById("startChargingBtn");
    const completeBtn = document.getElementById("completeChargingBtn");
    const leaveBtn = document.getElementById("leaveQueueBtn");
    const guestLoginBtn = document.getElementById("guestQueueLoginBtn");

    if (!badge || !posEl || !aheadEl || !waitEl || !availEl || !statusTextEl || !msgEl) return;

    if (totalEl) {
      const cardQueueCount =
        pq.status === "waiting"
          ? Number(pq.vehiclesAhead || 0)
          : pq.status === "charging"
            ? 0
            : Number(pq.totalWaitingCount || 0);
      totalEl.textContent = String(cardQueueCount);
    }
    availEl.textContent = `${station.availableBays} / ${station.totalBays}`;

    [joinBtn, startBtn, completeBtn, leaveBtn, guestLoginBtn].forEach((btn) => {
      if (btn) btn.classList.add("hidden");
    });

    if (!currentUid) {
      badge.textContent = "Sign In Required";
      badge.className = "badge badge-neutral";
      posEl.textContent = "--";
      aheadEl.textContent = "--";
      waitEl.textContent = "--";
      statusTextEl.textContent = "Guest Mode";
      msgEl.textContent =
        "Sign in with your account to join the shared queue and view your personal queue position and waiting time.";
      if (guestLoginBtn) guestLoginBtn.classList.remove("hidden");
      return;
    }

    if (pq.status === "waiting") {
      const waitDisplay =
        hybridPredictionState &&
          hybridPredictionState.lastData &&
          hybridPredictionState.lastData.final_wait_minutes != null
          ? formatHybridDecimalMinutes(hybridPredictionState.lastData.final_wait_minutes)
          : formatHybridDecimalMinutes(pq.waitMinutes);
      badge.textContent = "Waiting";
      badge.className = "badge badge-info";
      posEl.textContent = `#${pq.queuePosition}`;
      aheadEl.textContent = String(pq.vehiclesAhead);
      waitEl.textContent = waitDisplay;
      statusTextEl.textContent = "Waiting";

      if (pq.vehiclesAhead < station.availableBays && station.availableBays > 0) {
        msgEl.textContent =
          pq.queuePosition === 1
            ? "You are #1 in line and a charging bay is available. Click Start Charging to claim a bay."
            : `You are #${pq.queuePosition} in line and ${station.availableBays} bays are available. Click Start Charging to claim a bay.`;
        if (startBtn) startBtn.classList.remove("hidden");
      } else if (pq.queuePosition === 1) {
        msgEl.textContent =
          "You are next in line (#1). Waiting for one of the 2 charging bays to become available.";
      } else {
        msgEl.textContent =
          `There ${pq.vehiclesAhead === 1 ? "is 1 vehicle" : `are ${pq.vehiclesAhead} vehicles`} ahead of you. Positions update automatically in real time.`;
      }
      if (leaveBtn) leaveBtn.classList.remove("hidden");
    } else if (pq.status === "charging") {
      const bayLabel = pq.assignedBayId === "bay1" ? "Bay 1" : pq.assignedBayId === "bay2" ? "Bay 2" : "Assigned Bay";
      badge.textContent = "Charging";
      badge.className = "badge badge-available";
      posEl.textContent = "Charging";
      aheadEl.textContent = "0";
      waitEl.textContent = "0 min";
      statusTextEl.textContent = `Charging (${bayLabel})`;
      msgEl.textContent = `Your vehicle is currently charging on ${bayLabel}. Click Complete Charging when finished.`;
      if (completeBtn) completeBtn.classList.remove("hidden");
    } else if (pq.status === "completed") {
      badge.textContent = "Completed";
      badge.className = "badge badge-available";
      posEl.textContent = "Completed";
      aheadEl.textContent = "0";
      waitEl.textContent = "0 min";
      statusTextEl.textContent = "Completed";
      msgEl.textContent = "Your charging session is completed. You can join the queue again if needed.";
      if (joinBtn) {
        joinBtn.textContent = "Join Queue Again";
        joinBtn.classList.remove("hidden");
      }
    } else {
      badge.textContent = "Not in Queue";
      badge.className = "badge badge-neutral";
      posEl.textContent = "--";
      aheadEl.textContent = "--";
      waitEl.textContent = "--";
      statusTextEl.textContent = "Not in Queue";
      msgEl.textContent =
        "You are not currently in the shared queue for this station. Click Join Queue to enter.";
      if (joinBtn) {
        joinBtn.textContent = "Join Queue";
        joinBtn.classList.remove("hidden");
      }
    }
  }

  let hybridPredictionState = {
    lastSignature: null,
    inFlight: false,
    lastData: null
  };

  function formatMinutesDisplay(val) {
    if (val == null || Number.isNaN(Number(val))) return "--";
    const num = Math.max(0, Number(val));
    if (num < 1 && num > 0) return `${num.toFixed(1)} min`;
    return window.QueueModel
      ? window.QueueModel.formatDuration(Math.round(num))
      : `${Math.round(num)} min`;
  }

  function formatHybridDecimalMinutes(val) {
    if (val == null || Number.isNaN(Number(val))) return "--";
    const num = Math.max(0, Number(val));
    if (num >= 60) {
      return window.QueueModel
        ? window.QueueModel.formatDuration(Math.round(num))
        : `${Math.round(num)} min`;
    }
    const rounded1 = Math.round(num * 10) / 10;
    return Number.isInteger(rounded1) ? `${rounded1} min` : `${rounded1.toFixed(1)} min`;
  }

  function renderHybridPredictionCard(result) {
    const badgeEl = document.getElementById("hybridPredictionBadge");
    const finalEl = document.getElementById("hybridFinalWait");
    const mm2El = document.getElementById("hybridMm2Wait");
    const mlEl = document.getElementById("hybridMlWait");
    if (!badgeEl || !finalEl || !mm2El || !mlEl) return;

    if (!result) {
      badgeEl.textContent = "M/M/2 Fallback";
      badgeEl.className = "badge badge-sample";
      finalEl.textContent = "--";
      mm2El.textContent = "--";
      mlEl.textContent = "Offline / Unavailable";
      return;
    }

    const mm2Text = formatHybridDecimalMinutes(result.mm2_wait_minutes);
    const mlText = result.ml_wait_minutes != null
      ? formatHybridDecimalMinutes(result.ml_wait_minutes)
      : (result.iot_connected ? "Unavailable" : "IoT Offline");
    const finalText = formatHybridDecimalMinutes(result.final_wait_minutes);

    mm2El.textContent = mm2Text;
    mlEl.textContent = mlText;
    finalEl.textContent = finalText;

    if (result.prediction_source === "hybrid_mm2_ml") {
      badgeEl.textContent = "Hybrid Prediction: M/M/2 + Random Forest";
      badgeEl.className = "badge badge-available";
    } else if (result.prediction_source === "mm2_fallback_stale" || result.sensor_stale) {
      badgeEl.textContent = "M/M/2 Fallback (Stale Sensor Data)";
      badgeEl.className = "badge badge-sample";
    } else if (!result.iot_connected) {
      badgeEl.textContent = "M/M/2 Fallback (IoT Offline)";
      badgeEl.className = "badge badge-sample";
    } else {
      badgeEl.textContent = "M/M/2 Fallback (ML Unavailable)";
      badgeEl.className = "badge badge-info";
    }
  }

  function applyHybridWaitToKpis(personalQueue, hybridResult) {
    if (personalQueue && personalQueue.status === "charging") return;
    if (!hybridResult || hybridResult.final_wait_minutes == null) return;
    const finalMins = Number(hybridResult.final_wait_minutes);
    const waitText = formatHybridDecimalMinutes(finalMins);
    const kpiWaitEl = document.getElementById("kpiWaitTime");
    const summaryWaitEl = document.getElementById("summaryWaitLabel");
    const personalWaitEl = document.getElementById("personalEstimatedWait");
    const sessionWaitEl = document.getElementById("sessionWaitTime");
    const sessionTotalEl = document.getElementById("sessionTotalTime");
    const sessionNoteEl = document.getElementById("sessionServiceRateNote");

    if (kpiWaitEl) kpiWaitEl.textContent = waitText;
    if (summaryWaitEl) summaryWaitEl.textContent = waitText;
    if (personalWaitEl && personalQueue && personalQueue.status === "waiting") {
      personalWaitEl.textContent = waitText;
    }
    if (sessionWaitEl) sessionWaitEl.textContent = waitText;

    const estimate = state.carSession && state.carSession.chargingEstimate;
    if (sessionTotalEl && estimate) {
      const totalMins = Math.max(0, finalMins + Number(estimate.chargingMinutes || 0));
      sessionTotalEl.textContent = `${formatHybridDecimalMinutes(totalMins)}${estimate.isApproximate ? " (Approx.)" : ""}`;
    }
    if (sessionNoteEl && hybridResult.prediction_source === "hybrid_mm2_ml") {
      sessionNoteEl.textContent = estimate
        ? `Unified backend hybrid wait (${waitText}) + ${estimate.durationLabel} est. charging duration.`
        : `Unified backend hybrid wait (${waitText}) from M/M/2 + Random Forest. Select a car and enter SOC & charger power for charging and total time.`;
    }
  }

  function refreshHybridPrediction(station, personalQueue) {
    if (!station) return;

    const iotStale = Boolean(state.meta && state.meta.iotStale);
    const iotConnected = Boolean(
      state.meta && state.meta.dataSource === "firebase" && !state.meta.isDemo && !iotStale
    );
    const bay1 = station.bays && station.bays[0] ? station.bays[0] : {};
    const bay2 = station.bays && station.bays[1] ? station.bays[1] : {};

    const bay1Status = bay1.status === "Occupied" ? "OCCUPIED" : "EMPTY";
    const bay2Status = bay2.status === "Occupied" ? "OCCUPIED" : "EMPTY";
    const vehiclesAhead =
      personalQueue && personalQueue.status === "waiting" ? personalQueue.vehiclesAhead : null;
    const queueCount =
      vehiclesAhead != null
        ? vehiclesAhead
        : Number((personalQueue && personalQueue.totalWaitingCount) || 0);

    // Local fallback only if the backend server itself is unreachable
    const clientMm2 =
      station.availableBays > queueCount
        ? { waitMinutes: 0, waitLabel: "No wait" }
        : window.QueueModel.estimateWaitTime({
            availableBays: station.availableBays,
            queueCount,
            arrivalRate: station.arrivalRate,
            serviceRate: station.serviceRate
          });

    const sig = [
      station.id,
      iotConnected ? "live" : "offline",
      iotStale ? "stale" : "fresh",
      queueCount,
      vehiclesAhead,
      station.availableBays,
      station.occupiedBays,
      bay1Status,
      bay2Status,
      station.entryCount ?? "",
      station.exitCount ?? ""
    ].join("|");

    if (hybridPredictionState.lastSignature === sig && hybridPredictionState.lastData) {
      renderHybridPredictionCard(hybridPredictionState.lastData);
      applyHybridWaitToKpis(personalQueue, hybridPredictionState.lastData);
      return;
    }
    if (hybridPredictionState.inFlight || !window.EVApi || typeof window.EVApi.predictHybridWait !== "function") {
      return;
    }

    hybridPredictionState.inFlight = true;
    window.EVApi.predictHybridWait({
      station_id: "station_01",
      iot_connected: iotConnected,
      sensor_updated_at: station.sensorUpdatedAtMs ?? null,
      bay1: { status: bay1Status, distance_cm: bay1.distanceCm ?? null },
      bay2: { status: bay2Status, distance_cm: bay2.distanceCm ?? null },
      queue: queueCount,
      entry: station.entryCount ?? null,
      exit: station.exitCount ?? null,
      available_bays: station.availableBays,
      occupied_bays: station.occupiedBays,
      arrival_rate: station.arrivalRate,
      service_rate: station.serviceRate,
      vehicles_ahead: vehiclesAhead
    })
      .then((res) => {
        if (iotStale && res) {
          res.sensor_stale = true;
          res.prediction_source = "mm2_fallback_stale";
        }
        hybridPredictionState.lastSignature = sig;
        hybridPredictionState.lastData = res;
        renderHybridPredictionCard(res);
        applyHybridWaitToKpis(personalQueue, res);
      })
      .catch(() => {
        const fallbackRes = {
          mm2_wait_minutes: clientMm2.waitMinutes,
          ml_wait_minutes: null,
          final_wait_minutes: clientMm2.waitMinutes,
          prediction_source: iotStale ? "mm2_fallback_stale" : "mm2_fallback_error",
          sensor_stale: iotStale,
          ml_model_status: "unavailable",
          iot_connected: iotConnected
        };
        renderHybridPredictionCard(fallbackRes);
        applyHybridWaitToKpis(personalQueue, fallbackRes);
      })
      .finally(() => {
        hybridPredictionState.inFlight = false;
      });
  }

  // ==================== CAR SELECTION & CHARGING ESTIMATOR ====================
  function deduplicateCars(cars) {
    const seenKeys = new Set();
    const unique = [];

    (cars || []).forEach((car) => {
      const make = (car.manufacturer || "").trim();
      const model = (car.model || "").trim();
      const variant = (car.variant || "").trim();
      const cap = car.batteryCapacityKwh != null ? Number(car.batteryCapacityKwh) : null;

      const dedupeKey = `${make.toLowerCase()}|${model.toLowerCase()}|${variant.toLowerCase()}|${cap ?? ""}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);

      unique.push({
        carId: car.carId,
        manufacturer: make,
        model,
        variant,
        batteryCapacityKwh: cap,
        energyConsumptionKwhPerKm: car.energyConsumptionKwhPerKm,
        realWorldRangeKm: car.realWorldRangeKm
      });
    });

    return unique;
  }

  function createCarAutocomplete({
    rootEl,
    inputEl,
    dropdownEl,
    clearBtn,
    searchBtn = null,
    allowManualFallback = false,
    idPrefix = "car-ac",
    onSelect,
    onClear = null
  }) {
    if (!rootEl || !inputEl || !dropdownEl) return null;

    let debounceTimer = null;
    let requestSeq = 0;
    let options = [];
    let activeIndex = -1;
    let isOpen = false;

    function updateClearButton() {
      if (!clearBtn) return;
      clearBtn.classList.toggle("hidden", inputEl.value.trim().length === 0);
    }

    function closeDropdown() {
      isOpen = false;
      activeIndex = -1;
      dropdownEl.classList.add("hidden");
      inputEl.setAttribute("aria-expanded", "false");
      inputEl.removeAttribute("aria-activedescendant");
    }

    function openDropdown() {
      isOpen = true;
      dropdownEl.classList.remove("hidden");
      inputEl.setAttribute("aria-expanded", "true");
    }

    function updateActiveHighlight() {
      const btns = dropdownEl.querySelectorAll(".car-option");
      btns.forEach((btn, idx) => {
        const isActive = idx === activeIndex;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-selected", String(isActive));
        if (isActive) {
          inputEl.setAttribute("aria-activedescendant", btn.id);
          if (typeof btn.scrollIntoView === "function") {
            btn.scrollIntoView({ block: "nearest" });
          }
        }
      });
      if (activeIndex < 0) {
        inputEl.removeAttribute("aria-activedescendant");
      }
    }

    function selectItem(car) {
      const label = `${car.manufacturer} ${car.model}${car.variant ? ` (${car.variant})` : ""}`;
      inputEl.value = label;
      updateClearButton();
      closeDropdown();
      if (typeof onSelect === "function") {
        onSelect(car);
      }
    }

    function renderLoading() {
      options = [];
      activeIndex = -1;
      dropdownEl.innerHTML = `<div class="car-dropdown-state">Searching car catalog...</div>`;
      openDropdown();
    }

    function renderNoMatch(query) {
      options = [];
      activeIndex = -1;
      dropdownEl.innerHTML = `
        <div class="car-dropdown-state empty">
          <span><strong>No matching cars found</strong> for "${escapeHtml(query)}".</span>
          ${allowManualFallback
          ? `<button type="button" class="btn btn-outline btn-sm" data-manual-fallback="true">Enter Car Details Manually</button>`
          : `<span class="tiny-note muted">You can still sign in without selecting a car.</span>`
        }
        </div>
      `;
      const manualBtn = dropdownEl.querySelector('[data-manual-fallback="true"]');
      if (manualBtn) {
        manualBtn.addEventListener("click", () => {
          closeDropdown();
          openManualCarPanel(query);
        });
      }
      openDropdown();
    }

    function renderError(message, query) {
      options = [];
      activeIndex = -1;
      dropdownEl.innerHTML = `
        <div class="car-dropdown-state error">
          <span>${escapeHtml(message || "Unable to query car catalog.")}</span>
          ${allowManualFallback
          ? `<button type="button" class="btn btn-outline btn-sm" data-manual-fallback="true">Enter Car Details Manually</button>`
          : ""
        }
        </div>
      `;
      const manualBtn = dropdownEl.querySelector('[data-manual-fallback="true"]');
      if (manualBtn) {
        manualBtn.addEventListener("click", () => {
          closeDropdown();
          openManualCarPanel(query);
        });
      }
      openDropdown();
    }

    function renderOptions(uniqueCars) {
      options = uniqueCars;
      activeIndex = -1;
      dropdownEl.innerHTML = "";

      options.forEach((car, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "car-option";
        btn.id = `${idPrefix}-opt-${idx}`;
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", "false");

        const variantText = car.variant ? car.variant : "Standard";
        const capText = car.batteryCapacityKwh != null ? `${car.batteryCapacityKwh} kWh` : "Capacity N/A";

        btn.innerHTML = `
          <span class="car-option-main">
            <span class="car-option-title">${escapeHtml(car.manufacturer)} ${escapeHtml(car.model)}</span>
            <span class="car-option-sub">${escapeHtml(variantText)}</span>
          </span>
          <span class="car-option-cap">${escapeHtml(capText)}</span>
        `;

        btn.addEventListener("click", () => selectItem(car));
        btn.addEventListener("mouseenter", () => {
          activeIndex = idx;
          updateActiveHighlight();
        });

        dropdownEl.appendChild(btn);
      });

      openDropdown();
    }

    async function runSearch() {
      const query = inputEl.value.trim();
      updateClearButton();

      if (!query) {
        requestSeq += 1;
        closeDropdown();
        return;
      }

      const currentSeq = ++requestSeq;
      renderLoading();

      try {
        const data = await window.EVApi.searchCars(query);
        if (currentSeq !== requestSeq) return;

        const uniqueCars = deduplicateCars(data.cars || []);
        if (uniqueCars.length === 0) {
          renderNoMatch(query);
          return;
        }
        renderOptions(uniqueCars);
      } catch (err) {
        if (currentSeq !== requestSeq) return;
        renderError(err.message, query);
      }
    }

    function scheduleSearch() {
      clearTimeout(debounceTimer);
      updateClearButton();
      const query = inputEl.value.trim();
      if (!query) {
        requestSeq += 1;
        closeDropdown();
        return;
      }
      debounceTimer = setTimeout(runSearch, 250);
    }

    inputEl.addEventListener("input", scheduleSearch);

    inputEl.addEventListener("focus", () => {
      if (inputEl.value.trim() && options.length > 0 && !isOpen) {
        openDropdown();
      }
    });

    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        if (options.length > 0) {
          e.preventDefault();
          if (!isOpen) openDropdown();
          activeIndex = (activeIndex + 1) % options.length;
          updateActiveHighlight();
        }
      } else if (e.key === "ArrowUp") {
        if (options.length > 0) {
          e.preventDefault();
          if (!isOpen) openDropdown();
          activeIndex = activeIndex <= 0 ? options.length - 1 : activeIndex - 1;
          updateActiveHighlight();
        }
      } else if (e.key === "Enter") {
        if (isOpen && activeIndex >= 0 && options[activeIndex]) {
          e.preventDefault();
          selectItem(options[activeIndex]);
        } else if (searchBtn) {
          e.preventDefault();
          clearTimeout(debounceTimer);
          runSearch();
        }
      } else if (e.key === "Escape") {
        if (isOpen) {
          e.preventDefault();
          closeDropdown();
        }
      }
    });

    if (searchBtn) {
      searchBtn.addEventListener("click", () => {
        clearTimeout(debounceTimer);
        runSearch();
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        clearTimeout(debounceTimer);
        requestSeq += 1;
        inputEl.value = "";
        options = [];
        updateClearButton();
        closeDropdown();
        if (typeof onClear === "function") {
          onClear();
        }
        inputEl.focus();
      });
    }

    document.addEventListener("click", (e) => {
      if (!rootEl.contains(e.target)) {
        closeDropdown();
      }
    });

    updateClearButton();

    return {
      runSearch,
      closeDropdown,
      clearInput() {
        inputEl.value = "";
        options = [];
        updateClearButton();
        closeDropdown();
      }
    };
  }

  let estimatorAutocomplete = null;
  let signupAutocomplete = null;

  function bindCarEstimatorHandlers() {
    const searchInput = document.getElementById("carSearchInput");
    const searchBtn = document.getElementById("carSearchBtn");
    const toggleManualBtn = document.getElementById("toggleManualCarBtn");
    const cancelManualBtn = document.getElementById("cancelManualCarBtn");
    const cancelChangeCarBtn = document.getElementById("cancelChangeCarBtn");
    const manualForm = document.getElementById("manualCarForm");
    const chargerTypeSelect = document.getElementById("chargerTypeSelect");
    const chargerPowerInput = document.getElementById("chargerPowerInput");
    const estimateForm = document.getElementById("chargingEstimateForm");

    if (!searchInput || !searchBtn) return;

    estimatorAutocomplete = createCarAutocomplete({
      rootEl: document.getElementById("estimatorCarAutocomplete"),
      inputEl: searchInput,
      dropdownEl: document.getElementById("carSearchResults"),
      clearBtn: document.getElementById("estimatorCarClearBtn"),
      searchBtn,
      allowManualFallback: true,
      idPrefix: "est-car",
      onSelect: (car) => {
        selectDatasetCar(car);
      },
      onClear: () => {
        clearElementError("chargingFormError");
      }
    });

    toggleManualBtn.addEventListener("click", () => {
      openManualCarPanel();
    });

    cancelManualBtn.addEventListener("click", () => {
      manualForm.classList.add("hidden");
      clearElementError("manualCarError");
    });

    if (cancelChangeCarBtn) {
      cancelChangeCarBtn.addEventListener("click", () => {
        state.isChangingCar = false;
        manualForm.classList.add("hidden");
        clearElementError("manualCarError");
        if (estimatorAutocomplete) {
          estimatorAutocomplete.clearInput();
        }
        renderCarEstimator();
      });
    }

    manualForm.addEventListener("submit", handleManualCarSubmit);

    chargerTypeSelect.addEventListener("change", () => {
      const selectedType = chargerTypeSelect.value;
      state.carSession.chargerType = selectedType;
      const configuredKw = window.QueueModel.CHARGER_POWER_CONFIG[selectedType];
      if (configuredKw && Number(configuredKw) > 0) {
        chargerPowerInput.value = String(configuredKw);
        state.carSession.chargerPowerKw = Number(configuredKw);
      } else {
        chargerPowerInput.value = "";
        state.carSession.chargerPowerKw = null;
      }
      state.carSession.chargingEstimate = null;
      saveCarSession();
      renderCarEstimator();
      renderDashboard();
    });

    estimateForm.addEventListener("submit", handleChargingEstimateSubmit);
  }

  function clearElementError(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = "";
    el.classList.add("hidden");
  }

  function showElementError(id, message) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message;
    el.classList.remove("hidden");
  }

  function openManualCarPanel(prefillModel = "") {
    const manualForm = document.getElementById("manualCarForm");
    const modelInput = document.getElementById("manualModelInput");
    const chargerSelect = document.getElementById("manualChargerTypeSelect");

    manualForm.classList.remove("hidden");
    clearElementError("manualCarError");
    if (prefillModel && !modelInput.value.trim()) {
      modelInput.value = prefillModel;
    }
    chargerSelect.value = state.carSession.chargerType || "AC";
  }

  function selectDatasetCar(car) {
    state.carSession.selectedCar = {
      carId: car.carId,
      manufacturer: car.manufacturer,
      model: car.model,
      variant: car.variant || "",
      batteryCapacityKwh: car.batteryCapacityKwh,
      isManual: false
    };

    state.isChangingCar = false;
    document.getElementById("manualCarForm").classList.add("hidden");
    if (estimatorAutocomplete) {
      estimatorAutocomplete.clearInput();
    }
    recomputeChargingIfReady();
    saveCarSession();
    syncSelectedCarToProfile(state.carSession.selectedCar, state.carSession.chargerType);
    renderCarEstimator();
    renderDashboard();
    showToast(`Selected ${car.manufacturer} ${car.model}`);
  }

  function handleManualCarSubmit(e) {
    e.preventDefault();
    clearElementError("manualCarError");

    const manufacturer = document.getElementById("manualMakeInput").value.trim();
    const model = document.getElementById("manualModelInput").value.trim();
    const variant = document.getElementById("manualVariantInput").value.trim();
    const batteryRaw = document.getElementById("manualBatteryInput").value;
    const batteryCapacityKwh = Number(batteryRaw);
    const chargerType = document.getElementById("manualChargerTypeSelect").value;

    if (!manufacturer) {
      showElementError("manualCarError", "Please enter the car manufacturer.");
      return;
    }
    if (!model) {
      showElementError("manualCarError", "Please enter the car model.");
      return;
    }
    if (!Number.isFinite(batteryCapacityKwh) || batteryCapacityKwh <= 0) {
      showElementError("manualCarError", "Battery capacity must be a positive number (kWh).");
      return;
    }

    state.carSession.selectedCar = {
      carId: null,
      manufacturer,
      model,
      variant,
      batteryCapacityKwh,
      isManual: true
    };
    state.carSession.chargerType = chargerType;

    const configuredKw = window.QueueModel.CHARGER_POWER_CONFIG[chargerType];
    if (configuredKw && Number(configuredKw) > 0) {
      state.carSession.chargerPowerKw = Number(configuredKw);
    }

    state.isChangingCar = false;
    document.getElementById("manualCarForm").classList.add("hidden");
    if (estimatorAutocomplete) {
      estimatorAutocomplete.clearInput();
    }
    recomputeChargingIfReady();
    saveCarSession();
    syncSelectedCarToProfile(state.carSession.selectedCar, chargerType);
    renderCarEstimator();
    renderDashboard();
    showToast("Manual car details applied (estimate mode)");
  }

  function handleChargingEstimateSubmit(e) {
    e.preventDefault();
    clearElementError("chargingFormError");

    const car = state.carSession.selectedCar;
    if (!car) {
      showElementError("chargingFormError", "Please search and select a car (or enter car details manually) first.");
      return;
    }
    if (!Number.isFinite(Number(car.batteryCapacityKwh)) || Number(car.batteryCapacityKwh) <= 0) {
      showElementError("chargingFormError", "Selected car does not have a valid positive battery capacity.");
      return;
    }

    const chargerType = document.getElementById("chargerTypeSelect").value;
    const chargerPowerRaw = document.getElementById("chargerPowerInput").value.trim();
    const currentSocRaw = document.getElementById("currentSocInput").value.trim();
    const targetSocRaw = document.getElementById("targetSocInput").value.trim();

    if (!chargerPowerRaw) {
      showElementError("chargingFormError", "Please enter the actual charger power in kW.");
      return;
    }
    if (currentSocRaw === "" || targetSocRaw === "") {
      showElementError("chargingFormError", "Please enter both current and target battery percentages.");
      return;
    }

    const chargerPowerKw = Number(chargerPowerRaw);
    const currentSoc = Number(currentSocRaw);
    const targetSoc = Number(targetSocRaw);

    try {
      const estimate = window.QueueModel.estimateChargingDuration({
        batteryCapacityKwh: car.batteryCapacityKwh,
        currentSoc,
        targetSoc,
        chargerPowerKw,
        vehicleMaxPowerKw: null
      });

      state.carSession.chargerType = chargerType;
      state.carSession.chargerPowerKw = chargerPowerKw;
      state.carSession.currentSoc = currentSoc;
      state.carSession.targetSoc = targetSoc;
      state.carSession.chargingEstimate = estimate;

      saveCarSession();
      syncSelectedCarToProfile(car, chargerType);
      renderCarEstimator();
      renderDashboard();
      showToast("Charging & M/M/2 total time updated");
    } catch (err) {
      showElementError("chargingFormError", err.message);
    }
  }

  function recomputeChargingIfReady() {
    const car = state.carSession.selectedCar;
    const { chargerPowerKw, currentSoc, targetSoc } = state.carSession;
    if (
      !car ||
      !Number.isFinite(Number(car.batteryCapacityKwh)) ||
      Number(car.batteryCapacityKwh) <= 0 ||
      !Number.isFinite(Number(chargerPowerKw)) ||
      Number(chargerPowerKw) <= 0 ||
      currentSoc === "" ||
      targetSoc === ""
    ) {
      state.carSession.chargingEstimate = null;
      return;
    }

    try {
      state.carSession.chargingEstimate = window.QueueModel.estimateChargingDuration({
        batteryCapacityKwh: car.batteryCapacityKwh,
        currentSoc: Number(currentSoc),
        targetSoc: Number(targetSoc),
        chargerPowerKw: Number(chargerPowerKw),
        vehicleMaxPowerKw: null
      });
    } catch {
      state.carSession.chargingEstimate = null;
    }
  }

  function syncSelectedCarToProfile(car, chargerType) {
    if (!car || !state.user) return;
    const label = `${car.manufacturer} ${car.model}${car.variant ? ` (${car.variant})` : ""}`;
    state.user.vehicle = label;
    state.user.connector = chargerType === "DC" ? "CCS2 (DC Fast)" : "Type 2 (AC)";
    localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(state.user));
    saveUserCarRecord(state.user, car);
    window.FirebaseSensorService.saveProfilePreferences(state.user);
    renderProfileSection();
  }

  function renderCarEstimator() {
    const badge = document.getElementById("selectedCarBadge");
    const titleEl = document.getElementById("estimatorCardTitle");
    const summaryBox = document.getElementById("selectedCarSummary");
    const searchControls = document.getElementById("estimatorSearchControls");
    const changeCarHeader = document.getElementById("changeCarHeader");
    const chargerTypeSelect = document.getElementById("chargerTypeSelect");
    const chargerPowerInput = document.getElementById("chargerPowerInput");
    const chargerPowerNote = document.getElementById("chargerPowerNote");
    const currentSocInput = document.getElementById("currentSocInput");
    const targetSocInput = document.getElementById("targetSocInput");

    if (!badge || !summaryBox) return;

    const { selectedCar, chargerType, chargerPowerKw, currentSoc, targetSoc } = state.carSession;
    const hasCar = Boolean(selectedCar);
    const showSearchControls = !hasCar || state.isChangingCar;

    if (searchControls) {
      searchControls.classList.toggle("hidden", !showSearchControls);
    }
    if (changeCarHeader) {
      changeCarHeader.classList.toggle("hidden", !(hasCar && state.isChangingCar));
    }
    if (titleEl) {
      titleEl.textContent = hasCar && !state.isChangingCar
        ? "Your EV & Charging Details"
        : "Select EV & Charging Details";
    }

    if (chargerTypeSelect) {
      chargerTypeSelect.value = chargerType || "AC";
    }

    const activeType = chargerTypeSelect ? chargerTypeSelect.value : (chargerType || "AC");
    const configuredKw = window.QueueModel.CHARGER_POWER_CONFIG[activeType];
    if (chargerPowerInput) {
      if (chargerPowerKw != null && Number(chargerPowerKw) > 0) {
        chargerPowerInput.value = String(chargerPowerKw);
      } else if (configuredKw && Number(configuredKw) > 0) {
        chargerPowerInput.value = String(configuredKw);
      }
    }

    if (chargerPowerNote) {
      chargerPowerNote.textContent =
        configuredKw && Number(configuredKw) > 0
          ? `Configured ${activeType} charger power: ${configuredKw} kW. Vehicle max charging power is unavailable in car_catalog.csv, so estimates are approximate.`
          : `Actual ${activeType} charger power is not configured in hardware settings yet; enter your station charger's kW rating. Vehicle max charging power is unavailable in car_catalog.csv, so estimates are approximate.`;
    }

    if (currentSocInput && currentSoc !== "" && document.activeElement !== currentSocInput) {
      currentSocInput.value = String(currentSoc);
    }
    if (targetSocInput && targetSoc !== "" && document.activeElement !== targetSocInput) {
      targetSocInput.value = String(targetSoc);
    }

    if (selectedCar) {
      badge.textContent = selectedCar.isManual ? "Manual Car (Estimate)" : "Selected EV";
      badge.className = selectedCar.isManual ? "badge badge-sample" : "badge badge-available";
      summaryBox.classList.remove("hidden");
      summaryBox.innerHTML = `
        <div class="selected-car-head">
          <strong>${escapeHtml(selectedCar.manufacturer)} ${escapeHtml(selectedCar.model)}</strong>
          <span class="badge ${selectedCar.isManual ? "badge-sample" : "badge-available"}">
            ${selectedCar.isManual ? "Manual Estimate" : "Catalog Match"}
          </span>
        </div>
        <div>
          ${selectedCar.variant ? `Variant: <strong>${escapeHtml(selectedCar.variant)}</strong> &bull; ` : ""}Battery: <strong>${selectedCar.batteryCapacityKwh} kWh</strong>
        </div>
        <div class="selected-car-actions">
          <span class="tiny-note muted">Charging estimate applies to this vehicle.</span>
          ${!state.isChangingCar
          ? `<button type="button" class="btn btn-outline btn-sm" id="changeCarBtn">Estimate for another EV</button>`
          : ""
        }
        </div>
      `;

      const changeBtn = document.getElementById("changeCarBtn");
      if (changeBtn) {
        changeBtn.addEventListener("click", () => {
          state.isChangingCar = true;
          document.getElementById("manualCarForm").classList.add("hidden");
          clearElementError("manualCarError");
          if (estimatorAutocomplete) {
            estimatorAutocomplete.clearInput();
          }
          renderCarEstimator();
          const inputEl = document.getElementById("carSearchInput");
          if (inputEl) inputEl.focus();
        });
      }
    } else {
      badge.textContent = "No Car Selected";
      badge.className = "badge badge-info";
      summaryBox.classList.add("hidden");
      summaryBox.innerHTML = "";
    }
  }

  function renderSessionTimeBreakdown(station, sessionTimes, personalQueue = null) {
    const waitEl = document.getElementById("sessionWaitTime");
    const chargeEl = document.getElementById("sessionChargingTime");
    const totalEl = document.getElementById("sessionTotalTime");
    const noteEl = document.getElementById("sessionServiceRateNote");
    if (!waitEl || !chargeEl || !totalEl || !noteEl) return;

    const estimate = state.carSession.chargingEstimate;
    const pq = personalQueue || state.personalQueue;
    waitEl.textContent = sessionTimes.waitingLabel;

    if (estimate) {
      chargeEl.textContent = `${estimate.durationLabel} (Approx. • ${estimate.chargingEnergyKwh} kWh @ ${estimate.effectivePowerKw} kW)`;
      totalEl.textContent = `${sessionTimes.totalLabel}${estimate.isApproximate ? " (Approx.)" : ""}`;
      if (pq && pq.status === "waiting") {
        noteEl.textContent =
          `Unified wait (${sessionTimes.waitingLabel}) for Position #${pq.queuePosition} (${pq.vehiclesAhead} ahead) + ${estimate.durationLabel} est. charging duration.`;
      } else {
        noteEl.textContent =
          `Unified backend wait (${sessionTimes.waitingLabel}) + ${estimate.durationLabel} est. charging duration.`;
      }
    } else {
      chargeEl.textContent = "--";
      totalEl.textContent = "--";
      noteEl.textContent =
        pq && pq.status === "waiting"
          ? `Unified wait (${sessionTimes.waitingLabel}) for Position #${pq.queuePosition} (${pq.vehiclesAhead} ahead). Enter SOC & charger power for charging and total time.`
          : `Showing unified backend wait time (${sessionTimes.waitingLabel}). Select a car and enter SOC & charger power for charging and total time.`;
    }
  }

  function renderDashboardStationSummary(station, isDemo) {
    const el = document.getElementById("dashboardStationSummary");
    if (!el) return;
    el.innerHTML = `
      <p><strong>${station.name}</strong> ${isDemo ? '<span class="badge badge-sample">DEMO</span>' : ""}</p>
      <p class="muted small-note">${station.location}</p>
      <div class="station-detail-grid">
        <div class="detail-chip">
          <span>Bay Availability</span>
          <strong>${station.availableBays} of ${station.totalBays} Available</strong>
        </div>
        <div class="detail-chip">
          <span>Data Source</span>
          <strong>${isDemo ? "Demo Data" : "Live Sensors"}</strong>
        </div>
      </div>
    `;
  }

  // ==================== NEARBY STATIONS, JOURNEY SEARCH & MAP ====================
  function bindStationHandlers() {
    document.getElementById("requestLocationBtn").addEventListener("click", () => {
      requestUserLocation(true);
    });

    document.getElementById("stationsRefreshBtn").addEventListener("click", async () => {
      await loadAppState();
      showToast("ESP32 station status refreshed");
    });

    let pickedStartCoords = null;
    let pickedEndCoords = null;

    const applyMyLocationToStart = async () => {
      const startInput = document.getElementById("journeyStartInput");
      const gpsBtn = document.getElementById("fillStartGpsBtn");
      clearSearchError();
      if (gpsBtn) {
        gpsBtn.disabled = true;
        gpsBtn.textContent = "Locating...";
      }
      const coords = state.location.coords || (await requestUserLocation(true));
      if (gpsBtn) {
        gpsBtn.disabled = false;
        gpsBtn.textContent = "Use My Current Location";
      }
      if (coords) {
        pickedStartCoords = { lat: coords.lat, lng: coords.lng };
        startInput.value = `My Location (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`;
      } else {
        pickedStartCoords = null;
        startInput.value = "My Current Location";
      }
    };

    bindPlaceAutocomplete(
      "journeyStartInput",
      "journeyStartSuggestions",
      (item) => {
        pickedStartCoords = { lat: item.lat, lng: item.lng };
        clearSearchError();
      },
      () => {
        pickedStartCoords = null;
      },
      applyMyLocationToStart
    );

    bindPlaceAutocomplete("journeyEndInput", "journeyEndSuggestions", (item) => {
      pickedEndCoords = { lat: item.lat, lng: item.lng };
      clearSearchError();
    }, () => {
      pickedEndCoords = null;
    });

    document.getElementById("searchNearbyBtn").addEventListener("click", async () => {
      const nearbyInput = document.getElementById("nearbyLocationInput");
      const query = nearbyInput.value.trim();
      clearSearchError();

      const modelStation = getModelStation();
      if (modelStation) {
        state.selectedStationId = modelStation.id;
      }

      const btn = document.getElementById("searchNearbyBtn");
      btn.disabled = true;
      btn.textContent = "Searching...";

      if (!query && !state.location.coords) {
        await requestUserLocation(false);
      }

      let nearbyCoords = state.location.coords || getBaseCenterCoords(modelStation);
      if (query) {
        const geocoded = await geocodePlace(query);
        if (geocoded) nearbyCoords = geocoded;
      }

      btn.disabled = false;
      btn.textContent = "Search Nearby Station";

      state.search = {
        hasSearched: true,
        mode: "nearby",
        nearbyQuery: query,
        start: "",
        end: "",
        nearbyCoords,
        startCoords: null,
        endCoords: null,
        routeInfo: null,
        routeStations: [],
        selectedResultId: modelStation ? modelStation.id : null
      };

      renderStationsSection();
      renderDashboard();
      showToast("Found 1 ESP32 model station nearby");
    });

    document.getElementById("journeySearchForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const startInput = document.getElementById("journeyStartInput");
      const endInput = document.getElementById("journeyEndInput");
      const start = startInput.value.trim();
      const end = endInput.value.trim();

      if (!start || !end) {
        showSearchError("Please enter both Journey Start and Journey End locations.");
        if (!start) startInput.focus();
        else endInput.focus();
        return;
      }

      clearSearchError();
      hideAllAutocompletes();
      const modelStation = getModelStation();
      if (modelStation) {
        state.selectedStationId = modelStation.id;
      }

      const btn = document.getElementById("searchJourneyBtn");
      btn.disabled = true;
      btn.textContent = "Finding Route & Stations...";

      const base = state.location.coords || getBaseCenterCoords(modelStation);
      const isStartMyLoc = /^my (current )?location/i.test(start);
      const [geoStart, geoEnd] = await Promise.all([
        pickedStartCoords
          ? Promise.resolve(pickedStartCoords)
          : isStartMyLoc && state.location.coords
            ? Promise.resolve(state.location.coords)
            : geocodePlace(start),
        pickedEndCoords ? Promise.resolve(pickedEndCoords) : geocodePlace(end)
      ]);

      const startCoords = geoStart || { lat: base.lat - 0.015, lng: base.lng - 0.018 };
      const endCoords = geoEnd || { lat: base.lat + 0.018, lng: base.lng + 0.022 };

      const routeInfo = await fetchDrivingRoute(startCoords, endCoords);
      const routeStations = await fetchEvStationsAlongRoute(routeInfo.coordinates);

      btn.disabled = false;
      btn.textContent = "Search Along Journey";

      state.search = {
        hasSearched: true,
        mode: "journey",
        nearbyQuery: "",
        start,
        end,
        nearbyCoords: null,
        startCoords,
        endCoords,
        routeInfo,
        routeStations,
        selectedResultId: modelStation ? modelStation.id : null
      };

      renderStationsSection();
      renderDashboard();
      const totalCount = (modelStation ? 1 : 0) + routeStations.length;
      showToast(`Route ready: ${totalCount} EV station${totalCount === 1 ? "" : "s"} found on path`);
    });

    document.getElementById("fillStartGpsBtn").addEventListener("click", () => {
      applyMyLocationToStart();
    });

    document.getElementById("resetSearchBtn").addEventListener("click", () => {
      resetStationSearch();
    });

    const fullscreenBtn = document.getElementById("toggleMapFullscreenBtn");
    const mapCard = document.querySelector("#section-stations .map-card");
    const setMapFullscreen = (enable) => {
      if (!mapCard || !fullscreenBtn) return;
      mapCard.classList.toggle("map-fullscreen", enable);
      document.body.style.overflow = enable ? "hidden" : "";
      fullscreenBtn.textContent = enable ? "Exit Full Screen" : "Full Screen";
      setTimeout(() => {
        if (leafletMap) leafletMap.invalidateSize();
      }, 120);
    };

    if (fullscreenBtn && mapCard) {
      fullscreenBtn.addEventListener("click", () => {
        const isFull = mapCard.classList.contains("map-fullscreen");
        setMapFullscreen(!isFull);
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && mapCard.classList.contains("map-fullscreen")) {
          setMapFullscreen(false);
        }
      });
    }
  }

  function resetStationSearch() {
    state.search = {
      hasSearched: false,
      mode: null,
      nearbyQuery: "",
      start: "",
      end: "",
      nearbyCoords: null,
      startCoords: null,
      endCoords: null,
      routeInfo: null,
      routeStations: [],
      selectedResultId: null
    };
    hideAllAutocompletes();
    const nearbyInput = document.getElementById("nearbyLocationInput");
    const startInput = document.getElementById("journeyStartInput");
    const endInput = document.getElementById("journeyEndInput");
    if (nearbyInput) nearbyInput.value = "";
    if (startInput) startInput.value = "";
    if (endInput) endInput.value = "";
    clearSearchError();
    renderStationsSection();
  }

  function showSearchError(msg) {
    const errBox = document.getElementById("searchFormError");
    if (!errBox) return;
    errBox.textContent = msg;
    errBox.classList.remove("hidden");
  }

  function clearSearchError() {
    const errBox = document.getElementById("searchFormError");
    if (!errBox) return;
    errBox.textContent = "";
    errBox.classList.add("hidden");
  }

  function getPositionOnce(options) {
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, options);
    });
  }

  async function fetchApproxIpLocation() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch("https://ipwho.is/", { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const data = await res.json();
      if (data && data.success && typeof data.latitude === "number" && typeof data.longitude === "number") {
        return {
          lat: Number(data.latitude.toFixed(5)),
          lng: Number(data.longitude.toFixed(5)),
          city: data.city || ""
        };
      }
    } catch {
      clearTimeout(timer);
    }
    return null;
  }

  async function requestUserLocation(showFeedback = false) {
    if (!("geolocation" in navigator)) {
      state.location = {
        status: "unsupported",
        coords: null,
        message: "Browser location is not supported here. You can still search Nearby or Journey Start & End."
      };
      renderLocationStatus();
      renderProfileSection();
      return null;
    }

    if (!window.isSecureContext) {
      state.location = {
        status: "denied",
        coords: null,
        message: "Live GPS requires http://127.0.0.1, http://localhost, or HTTPS. Open the app on localhost/127.0.0.1 for live location."
      };
      renderLocationStatus();
      renderProfileSection();
      if (showFeedback) showToast("Open on localhost or HTTPS for live GPS");
      return null;
    }

    state.location = {
      status: "requesting",
      coords: state.location.coords,
      message: "Requesting browser live location..."
    };
    renderLocationStatus();

    let position = null;
    let geoError = null;

    try {
      position = await getPositionOnce({
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 30000
      });
    } catch (err1) {
      geoError = err1;
      // Retry once with lower accuracy (Wi-Fi/network) if not explicitly denied
      if (!err1 || err1.code !== 1) {
        try {
          position = await getPositionOnce({
            enableHighAccuracy: false,
            timeout: 10000,
            maximumAge: 60000
          });
          geoError = null;
        } catch (err2) {
          geoError = err2;
        }
      }
    }

    if (position) {
      const lat = Number(position.coords.latitude.toFixed(5));
      const lng = Number(position.coords.longitude.toFixed(5));
      const accuracy = Math.round(position.coords.accuracy || 0);
      const coords = { lat, lng, accuracy };
      state.location = {
        status: "granted",
        coords,
        message: `Live GPS active (${lat.toFixed(4)}, ${lng.toFixed(4)}). Map centered on your location.`
      };
      const startInput = document.getElementById("journeyStartInput");
      if (startInput && startInput.value === "My Current Location") {
        startInput.value = `My Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
      }
      if (state.search.hasSearched && state.search.mode === "nearby" && !state.search.nearbyQuery) {
        state.search.nearbyCoords = coords;
      }
      renderLocationStatus();
      renderFallbackMap();
      renderProfileSection();
      if (showFeedback) showToast("Live location updated");
      return coords;
    }

    // Fallback to approximate IP location if browser GPS failed/timed out
    const ipLoc = await fetchApproxIpLocation();
    if (ipLoc) {
      const coords = { lat: ipLoc.lat, lng: ipLoc.lng, accuracy: 2000 };
      const reason =
        geoError && geoError.code === 1
          ? "Browser GPS permission denied"
          : "Browser GPS unavailable";
      state.location = {
        status: "granted",
        coords,
        message: `${reason} — using approximate location${ipLoc.city ? ` (${ipLoc.city})` : ""} (${ipLoc.lat.toFixed(4)}, ${ipLoc.lng.toFixed(4)}). Allow GPS in browser site settings for exact location.`
      };
      if (state.search.hasSearched && state.search.mode === "nearby" && !state.search.nearbyQuery) {
        state.search.nearbyCoords = coords;
      }
      renderLocationStatus();
      renderFallbackMap();
      renderProfileSection();
      if (showFeedback) showToast("Using approximate location (enable browser GPS for exact)");
      return coords;
    }

    let errMsg = "Location unavailable. Allow location permission in browser settings or search manually.";
    if (geoError && geoError.code === 1) {
      errMsg = "Location permission denied. Click the lock/site-info icon in your browser address bar to allow Location.";
    } else if (geoError && geoError.code === 3) {
      errMsg = "Location request timed out. Check Windows/device Location settings or search manually.";
    }

    state.location = {
      status: "denied",
      coords: null,
      message: errMsg
    };
    renderLocationStatus();
    renderFallbackMap();
    renderProfileSection();
    if (showFeedback) showToast("Location unavailable — check browser permission");
    return null;
  }

  function renderLocationStatus() {
    const bar = document.getElementById("locationStatusBar");
    const text = document.getElementById("locationStatusText");
    bar.classList.remove("granted", "denied");

    if (state.search.hasSearched) {
      bar.classList.add("granted");
      if (state.search.mode === "journey") {
        const routeStats =
          state.search.routeInfo && state.search.routeInfo.distanceKm != null
            ? ` (${state.search.routeInfo.distanceKm} km • ~${state.search.routeInfo.durationMin} min)`
            : "";
        const totalOnPath = 1 + (state.search.routeStations ? state.search.routeStations.length : 0);
        text.textContent = `Route: ${state.search.start} → ${state.search.end}${routeStats} • ${totalOnPath} EV station${totalOnPath === 1 ? "" : "s"} on path.`;
      } else {
        const areaText = state.search.nearbyQuery
          ? `near "${state.search.nearbyQuery}"`
          : state.location.coords
            ? `near your location (${Number(state.location.coords.lat).toFixed(4)}, ${Number(state.location.coords.lng).toFixed(4)})`
            : "nearby";
        text.textContent = `Showing 1 ESP32 model station ${areaText}.`;
      }
      return;
    }

    if (state.location.status === "granted") {
      bar.classList.add("granted");
    } else if (state.location.status === "denied" || state.location.status === "unsupported") {
      bar.classList.add("denied");
    }

    text.textContent = state.location.message;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderStationsSection() {
    const results = getSearchedStations();
    const station = results[0] || null;
    const isGlobalDemo = Boolean(state.meta.isDemo || (getModelStation() && getModelStation().isDemo));

    document.getElementById("stationsDemoBadge").classList.toggle("hidden", !isGlobalDemo);
    document.getElementById("resetSearchBtn").classList.toggle("hidden", !state.search.hasSearched);
    renderLocationStatus();

    const mapNotice = document.getElementById("mapConfigNotice");
    const mapBadge = document.getElementById("mapStatusBadge");
    const leafletReady = typeof window.L !== "undefined";
    mapNotice.classList.toggle("hidden", leafletReady);
    mapBadge.textContent = leafletReady
      ? state.meta.iotConnected
        ? "OpenStreetMap • ESP32 Live"
        : "OpenStreetMap • Leaflet"
      : "Offline Map Fallback";

    const detailCard = document.getElementById("selectedStationCard");
    const listEl = document.getElementById("stationList");
    const countBadge = document.getElementById("nearbyCountBadge");
    if (!detailCard || !listEl || !countBadge) return;

    if (!state.search.hasSearched || !station) {
      detailCard.innerHTML = `
        <div class="card-header">
          <h3>Search to View Station</h3>
          <span class="badge badge-neutral">1 ESP32 Model Ready</span>
        </div>
        <div class="card-body">
          <p class="muted small-note">
            Use <strong>Search Nearby Station</strong> or enter your <strong>Journey Start &amp; End</strong> above to locate our ESP32-connected charging station on the map.
          </p>
        </div>
      `;
      countBadge.textContent = "Search to View";
      listEl.innerHTML = `
        <div class="search-empty-state">
          No search run yet. After searching, only our <strong>1 ESP32 model station</strong> will be displayed here and on the map.
        </div>
      `;
      renderFallbackMap();
      return;
    }

    const activeId = state.search.selectedResultId || (station ? station.id : null);
    const activeItem = results.find((r) => r.id === activeId) || station;
    const isDemo = Boolean(state.meta.isDemo || station.isDemo);
    const matchContext =
      state.search.mode === "journey"
        ? `Journey route: ${escapeHtml(state.search.start)} → ${escapeHtml(state.search.end)}`
        : state.search.nearbyQuery
          ? `Nearby area: ${escapeHtml(state.search.nearbyQuery)}`
          : "Nearby current location";

    if (activeItem && activeItem.isOsm) {
      detailCard.innerHTML = `
        <div class="card-header">
          <div>
            <h3>${escapeHtml(activeItem.name)}</h3>
          </div>
          <span class="badge badge-info">OpenStreetMap EV</span>
        </div>
        <div class="card-body">
          <p class="muted small-note">${escapeHtml(activeItem.address || "Public EV Charging Station along route")}</p>
          <p class="small-note"><strong>Match:</strong> ${matchContext}</p>
          <div class="station-detail-grid">
            <div class="detail-chip">
              <span>Operator</span>
              <strong>${escapeHtml(activeItem.operator || "Public / Listed on OSM")}</strong>
            </div>
            <div class="detail-chip">
              <span>Capacity / Sockets</span>
              <strong>${escapeHtml(activeItem.capacity || "Not specified")}</strong>
            </div>
            <div class="detail-chip">
              <span>Distance from Path</span>
              <strong>${activeItem.routeDistKm != null ? `${activeItem.routeDistKm.toFixed(1)} km` : "On route"}</strong>
            </div>
            <div class="detail-chip">
              <span>Coordinates</span>
              <strong>${activeItem.lat.toFixed(4)}, ${activeItem.lng.toFixed(4)}</strong>
            </div>
          </div>
          <a class="btn btn-outline btn-sm" style="margin-top: 12px; text-decoration: none;"
             href="https://www.openstreetmap.org/?mlat=${activeItem.lat}&mlon=${activeItem.lng}#map=16/${activeItem.lat}/${activeItem.lng}"
             target="_blank" rel="noopener noreferrer">
            View on OpenStreetMap &rarr;
          </a>
        </div>
      `;
    } else {
      detailCard.innerHTML = `
        <div class="card-header">
          <div>
            <h3>${escapeHtml(station.name)}</h3>
          </div>
          <span class="badge ${station.availableBays > 0 ? "badge-available" : "badge-occupied"}">
            ${station.availableBays} / ${station.totalBays} Available
          </span>
        </div>
        <div class="card-body">
          <p class="muted small-note">${escapeHtml(station.location)}</p>
          <p class="small-note"><strong>Match:</strong> ${matchContext}</p>
          <div class="station-detail-grid">
            <div class="detail-chip">
              <span>Available Bays</span>
              <strong>${station.availableBays} of ${station.totalBays}</strong>
            </div>
            <div class="detail-chip">
              <span>Occupied Bays</span>
              <strong>${station.occupiedBays} of ${station.totalBays}</strong>
            </div>
            <div class="detail-chip">
              <span>Vehicles in Queue</span>
              <strong>${station.queueCount} waiting</strong>
            </div>
            <div class="detail-chip">
              <span>Estimated Wait</span>
              <strong>${escapeHtml(station.waitLabel)}</strong>
            </div>
          </div>
          <p class="tiny-note muted" style="margin-top: 12px;">
            Source: ${isDemo ? "Demo Snapshot (Awaiting ESP32)" : "Live ESP32 Sensor Feed"} &bull; Updated: ${escapeHtml(state.meta.lastUpdated || "--")}
          </p>
          <button class="btn btn-primary btn-sm" id="selectStationDashboardBtn" style="margin-top: 8px;">
            Open Station on Dashboard
          </button>
        </div>
      `;

      document.getElementById("selectStationDashboardBtn").addEventListener("click", () => {
        switchSection("dashboard");
      });
    }

    countBadge.textContent =
      state.search.mode === "journey"
        ? `${results.length} on Path`
        : "1 ESP32 Station";
    listEl.innerHTML = "";

    results.forEach((r) => {
      const isSelected = r.id === activeItem.id;
      const item = document.createElement("div");
      item.className = `station-list-item ${isSelected ? "selected" : ""}`;
      if (r.isOsm) {
        item.innerHTML = `
          <div>
            <strong>${escapeHtml(r.name)}</strong>
            <div class="queue-sub">OSM Public EV${r.operator ? ` &bull; ${escapeHtml(r.operator)}` : ""}${r.routeDistKm != null ? ` &bull; ${r.routeDistKm.toFixed(1)} km from path` : ""}</div>
          </div>
          <span class="badge badge-info">On Path</span>
        `;
      } else {
        item.innerHTML = `
          <div>
            <strong>${escapeHtml(r.name)}</strong>
            <div class="queue-sub">ESP32 Model &bull; ${r.queueCount} in queue &bull; ${escapeHtml(r.waitLabel)}</div>
          </div>
          <span class="badge ${r.availableBays > 0 ? "badge-available" : "badge-occupied"}">
            ${r.availableBays}/${r.totalBays} Free
          </span>
        `;
      }
      item.addEventListener("click", () => {
        state.search.selectedResultId = r.id;
        if (!r.isOsm) {
          state.selectedStationId = r.id;
        }
        renderStationsSection();
        const marker = leafletMarkersById[r.id];
        if (marker && leafletMap) {
          leafletMap.panTo(marker.getLatLng());
          marker.openPopup();
        }
      });
      listEl.appendChild(item);
    });

    renderFallbackMap();
  }

  function selectStation(stationId) {
    state.selectedStationId = stationId;
    renderAll();
    const stn = getSelectedStation();
    if (stn) {
      showToast(`Selected ${stn.name}`);
    }
  }

  function truncateMapLabel(text, maxLen = 18) {
    const clean = String(text || "").trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
  }

  function getBaseCenterCoords(station) {
    if (station && typeof station.lat === "number" && typeof station.lng === "number") {
      return { lat: station.lat, lng: station.lng };
    }
    return { lat: 28.6139, lng: 77.2090 };
  }

  async function searchNominatim(query, limit = 5) {
    const clean = String(query || "").trim();
    if (!clean) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=${limit}&q=${encodeURIComponent(clean)}`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return [];
      const items = await res.json();
      if (!Array.isArray(items)) return [];
      return items.map((item) => {
        const parts = String(item.display_name || "").split(",");
        return {
          shortName: parts.slice(0, 2).join(",").trim() || item.display_name,
          displayName: item.display_name,
          lat: Number(item.lat),
          lng: Number(item.lon)
        };
      });
    } catch {
      clearTimeout(timer);
    }
    return [];
  }

  async function geocodePlace(query) {
    const results = await searchNominatim(query, 1);
    if (results.length > 0) {
      return { lat: results[0].lat, lng: results[0].lng };
    }
    return null;
  }

  function hideAllAutocompletes() {
    document.querySelectorAll(".autocomplete-list").forEach((el) => {
      el.classList.add("hidden");
      el.innerHTML = "";
    });
  }

  function bindPlaceAutocomplete(inputId, listId, onSelect, onManualEdit, onUseCurrentLocation = null) {
    const input = document.getElementById(inputId);
    const list = document.getElementById(listId);
    if (!input || !list) return;

    let debounceTimer = null;

    const prependCurrentLocationOption = () => {
      if (!onUseCurrentLocation) return;
      const gpsRow = document.createElement("div");
      gpsRow.className = "autocomplete-item";
      gpsRow.innerHTML = `<strong>📍 Use My Current Location</strong><span>${state.location.coords
        ? `${state.location.coords.lat.toFixed(4)}, ${state.location.coords.lng.toFixed(4)}`
        : "Detect via browser GPS"
        }</span>`;
      gpsRow.addEventListener("mousedown", (e) => {
        e.preventDefault();
        list.classList.add("hidden");
        list.innerHTML = "";
        onUseCurrentLocation();
      });
      list.appendChild(gpsRow);
    };

    input.addEventListener("focus", () => {
      if (onUseCurrentLocation && !input.value.trim()) {
        list.innerHTML = "";
        prependCurrentLocationOption();
        list.classList.remove("hidden");
      }
    });

    input.addEventListener("input", () => {
      if (onManualEdit) onManualEdit();
      clearTimeout(debounceTimer);
      const q = input.value.trim();
      if (q.length < 3) {
        list.innerHTML = "";
        if (onUseCurrentLocation && q.length === 0) {
          prependCurrentLocationOption();
          list.classList.remove("hidden");
        } else {
          list.classList.add("hidden");
        }
        return;
      }

      debounceTimer = setTimeout(async () => {
        const items = await searchNominatim(q, 5);
        if (input.value.trim() !== q) return;
        list.innerHTML = "";
        prependCurrentLocationOption();
        if (items.length === 0 && !onUseCurrentLocation) {
          list.classList.add("hidden");
          return;
        }
        items.forEach((item) => {
          const row = document.createElement("div");
          row.className = "autocomplete-item";
          row.innerHTML = `<strong>${escapeHtml(item.shortName)}</strong><span>${escapeHtml(item.displayName)}</span>`;
          row.addEventListener("mousedown", (e) => {
            e.preventDefault();
            input.value = item.shortName;
            list.classList.add("hidden");
            list.innerHTML = "";
            if (onSelect) onSelect(item);
          });
          list.appendChild(row);
        });
        list.classList.remove("hidden");
      }, 320);
    });

    input.addEventListener("blur", () => {
      setTimeout(() => {
        list.classList.add("hidden");
      }, 180);
    });
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  async function fetchDrivingRoute(startCoords, endCoords) {
    const fallback = {
      coordinates: [
        [startCoords.lat, startCoords.lng],
        [endCoords.lat, endCoords.lng]
      ],
      distanceKm: Number(haversineKm(startCoords.lat, startCoords.lng, endCoords.lat, endCoords.lng).toFixed(1)),
      durationMin: null
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `https://router.project-osrm.org/route/v1/driving/${startCoords.lng},${startCoords.lat};${endCoords.lng},${endCoords.lat}?overview=full&geometries=geojson`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return fallback;
      const data = await res.json();
      if (data && data.code === "Ok" && Array.isArray(data.routes) && data.routes.length > 0) {
        const route = data.routes[0];
        const coords = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        return {
          coordinates: coords.length >= 2 ? coords : fallback.coordinates,
          distanceKm: Number((route.distance / 1000).toFixed(1)),
          durationMin: Math.max(1, Math.round(route.duration / 60))
        };
      }
    } catch {
      clearTimeout(timer);
    }
    return fallback;
  }

  async function fetchEvStationsAlongRoute(routeCoords) {
    if (!Array.isArray(routeCoords) || routeCoords.length === 0) return [];

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    routeCoords.forEach(([lat, lng]) => {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    });

    const pad = 0.03; // ~3 km corridor padding
    const bbox = `${(minLat - pad).toFixed(5)},${(minLng - pad).toFixed(5)},${(maxLat + pad).toFixed(5)},${(maxLng + pad).toFixed(5)}`;
    const query = `[out:json][timeout:10];(node["amenity"="charging_station"](${bbox});way["amenity"="charging_station"](${bbox}););out center 80;`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch("https://overpass-api.de/api/interpreter", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return [];
      const data = await res.json();
      if (!data || !Array.isArray(data.elements)) return [];

      // Sample up to 60 points along route for fast distance-to-path check
      const step = Math.max(1, Math.floor(routeCoords.length / 60));
      const sampled = routeCoords.filter((_, idx) => idx % step === 0);
      sampled.push(routeCoords[routeCoords.length - 1]);

      const onPath = [];
      data.elements.forEach((el) => {
        const lat = el.lat != null ? el.lat : el.center && el.center.lat;
        const lng = el.lon != null ? el.lon : el.center && el.center.lon;
        if (typeof lat !== "number" || typeof lng !== "number") return;

        let minDist = Infinity;
        let closestIdx = 0;
        sampled.forEach(([rLat, rLng], idx) => {
          const d = haversineKm(lat, lng, rLat, rLng);
          if (d < minDist) {
            minDist = d;
            closestIdx = idx;
          }
        });

        if (minDist <= 3.5) {
          const tags = el.tags || {};
          const addrParts = [tags["addr:street"], tags["addr:city"]].filter(Boolean);
          onPath.push({
            id: `osm-${el.type}-${el.id}`,
            isOsm: true,
            name: tags.name || tags.operator || "Public EV Charging Station",
            operator: tags.operator || tags.network || "",
            address: addrParts.join(", ") || tags["addr:full"] || "",
            capacity: tags.capacity ? `${tags.capacity} bays` : tags["socket:type2"] ? "Type 2" : "",
            lat,
            lng,
            routeDistKm: minDist,
            routeOrder: closestIdx
          });
        }
      });

      onPath.sort((a, b) => a.routeOrder - b.routeOrder || a.routeDistKm - b.routeDistKm);
      return onPath.slice(0, 20);
    } catch {
      clearTimeout(timer);
    }
    return [];
  }

  function createPinIcon(bgColor, text, borderColor = "#ffffff") {
    return window.L.divIcon({
      className: "vq-leaflet-pin",
      html: `<div style="width:28px;height:28px;border-radius:50%;background:${bgColor};color:#fff;border:2.5px solid ${borderColor};display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,0.28);">${escapeHtml(text)}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14]
    });
  }

  function ensureLeafletMap() {
    const mapDiv = document.getElementById("fallbackMap");
    const stationsSec = document.getElementById("section-stations");
    if (!mapDiv || typeof window.L === "undefined") return false;
    if (stationsSec && !stationsSec.classList.contains("active")) return false;

    if (!leafletMap) {
      mapDiv.innerHTML = "";
      const base = state.location.coords || getBaseCenterCoords(getModelStation());
      leafletMap = window.L.map(mapDiv).setView([base.lat, base.lng], 13);
      window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19
      }).addTo(leafletMap);
      leafletLayerGroup = window.L.layerGroup().addTo(leafletMap);
      window.addEventListener("resize", () => {
        if (leafletMap) leafletMap.invalidateSize();
      });
    }
    return true;
  }

  function renderFallbackMap() {
    if (ensureLeafletMap()) {
      renderLeafletMap();
      return;
    }
    renderSvgFallbackMap();
  }

  function renderLeafletMap() {
    const L = window.L;
    leafletLayerGroup.clearLayers();
    leafletMarkersById = {};

    const visibleStations = getSearchedStations();
    const userCoords = state.location.coords;

    if (!state.search.hasSearched || visibleStations.length === 0) {
      const center = userCoords || getBaseCenterCoords(getModelStation());
      if (userCoords) {
        L.marker([userCoords.lat, userCoords.lng], {
          icon: createPinIcon("#2563eb", "●")
        })
          .bindPopup("<strong>Your Live Location</strong><br/>Search Nearby or Journey Start &amp; End above.")
          .addTo(leafletLayerGroup)
          .openPopup();
      }
      leafletMap.setView([center.lat, center.lng], 14);
      setTimeout(() => leafletMap.invalidateSize(), 60);
      return;
    }

    const station = visibleStations[0];
    const color = station.availableBays > 0 ? "#10b981" : "#f59e0b";
    const bounds = [];
    let stationCoords;

    if (state.search.mode === "journey" && state.search.startCoords && state.search.endCoords) {
      const sPt = state.search.startCoords;
      const ePt = state.search.endCoords;
      const routeCoords =
        state.search.routeInfo && Array.isArray(state.search.routeInfo.coordinates)
          ? state.search.routeInfo.coordinates
          : [
            [sPt.lat, sPt.lng],
            [ePt.lat, ePt.lng]
          ];

      const midPt = routeCoords[Math.floor(routeCoords.length / 2)] || [
        (sPt.lat + ePt.lat) / 2,
        (sPt.lng + ePt.lng) / 2
      ];
      stationCoords = { lat: midPt[0], lng: midPt[1] };

      L.polyline(routeCoords, {
        color: "#2563eb",
        weight: 5,
        opacity: 0.85
      }).addTo(leafletLayerGroup);

      L.marker([sPt.lat, sPt.lng], { icon: createPinIcon("#2563eb", "A") })
        .bindPopup(`<strong>Start:</strong> ${escapeHtml(state.search.start)}`)
        .addTo(leafletLayerGroup);

      L.marker([ePt.lat, ePt.lng], { icon: createPinIcon("#dc2626", "B") })
        .bindPopup(`<strong>End:</strong> ${escapeHtml(state.search.end)}`)
        .addTo(leafletLayerGroup);

      routeCoords.forEach((pt) => bounds.push(pt));

      // Plot all public EV stations found along the route (OpenStreetMap)
      if (Array.isArray(state.search.routeStations)) {
        state.search.routeStations.forEach((osmStn) => {
          const osmPopup = `
            <div style="min-width:160px;">
              <strong>${escapeHtml(osmStn.name)}</strong><br/>
              ${osmStn.operator ? `<span>Operator: ${escapeHtml(osmStn.operator)}</span><br/>` : ""}
              ${osmStn.capacity ? `<span>Capacity: ${escapeHtml(osmStn.capacity)}</span><br/>` : ""}
              <small style="color:#0d9488;font-weight:700;">OpenStreetMap EV Station</small>
            </div>
          `;
          const m = L.marker([osmStn.lat, osmStn.lng], {
            icon: createPinIcon("#0d9488", "⚡")
          })
            .bindPopup(osmPopup)
            .addTo(leafletLayerGroup);
          m.on("click", () => {
            state.search.selectedResultId = osmStn.id;
            renderStationsSection();
          });
          leafletMarkersById[osmStn.id] = m;
          bounds.push([osmStn.lat, osmStn.lng]);
        });
      }
    } else {
      const origin = state.search.nearbyCoords || userCoords || getBaseCenterCoords(station);
      stationCoords = {
        lat: origin.lat + 0.006,
        lng: origin.lng + 0.008
      };

      const originLabel = state.search.nearbyQuery
        ? escapeHtml(state.search.nearbyQuery)
        : userCoords
          ? "Your Live Location"
          : "Search Area";

      L.polyline(
        [
          [origin.lat, origin.lng],
          [stationCoords.lat, stationCoords.lng]
        ],
        { color: "#2563eb", weight: 3, dashArray: "6 6", opacity: 0.85 }
      ).addTo(leafletLayerGroup);

      L.marker([origin.lat, origin.lng], { icon: createPinIcon("#2563eb", "●") })
        .bindPopup(`<strong>${originLabel}</strong>`)
        .addTo(leafletLayerGroup);

      bounds.push([origin.lat, origin.lng]);
    }

    bounds.push([stationCoords.lat, stationCoords.lng]);

    const popupHtml = `
      <div style="min-width:170px;">
        <strong>${escapeHtml(station.name)}</strong><br/>
        <span style="color:#059669;font-weight:700;">${station.availableBays} / ${station.totalBays} Bays Free</span><br/>
        Queue: ${station.queueCount} &bull; Wait: ${escapeHtml(station.waitLabel)}<br/>
        <small style="color:#5a6f63;">ESP32 Model Station</small>
      </div>
    `;

    const stnMarker = L.marker([stationCoords.lat, stationCoords.lng], {
      icon: createPinIcon(color, String(station.availableBays))
    })
      .bindPopup(popupHtml)
      .addTo(leafletLayerGroup);

    leafletMarkersById[station.id] = stnMarker;
    stnMarker.on("click", () => {
      state.selectedStationId = station.id;
      state.search.selectedResultId = station.id;
    });
    if (!state.search.selectedResultId || state.search.selectedResultId === station.id) {
      stnMarker.openPopup();
    }

    if (bounds.length >= 2) {
      leafletMap.fitBounds(bounds, { padding: [45, 45], maxZoom: 15 });
    } else {
      leafletMap.setView([stationCoords.lat, stationCoords.lng], 14);
    }
    setTimeout(() => leafletMap.invalidateSize(), 60);
  }

  function renderSvgFallbackMap() {
    const mapDiv = document.getElementById("fallbackMap");
    const svgNS = "http://www.w3.org/2000/svg";

    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "fallback-svg");
    svg.setAttribute("viewBox", "0 0 540 320");
    svg.setAttribute("aria-label", "EV charging station search map");

    // Base road grid
    svg.innerHTML = `
      <rect width="540" height="320" fill="#eef6f0" />
      <path d="M0 95 H540 M0 220 H540 M150 0 V320 M360 0 V320" stroke="#ffffff" stroke-width="14" />
      <path d="M40 30 L500 290" stroke="#ffffff" stroke-width="10" stroke-dasharray="10 6" />
      <rect x="20" y="20" width="110" height="50" rx="8" fill="#d9ecdf" />
      <rect x="195" y="125" width="150" height="60" rx="10" fill="#d9ecdf" />
    `;

    const visibleStations = getSearchedStations();

    if (!state.search.hasSearched || visibleStations.length === 0) {
      const userLabel =
        state.location.status === "granted" ? "Your Location (Active)" : "Your Location";
      const idleGroup = document.createElementNS(svgNS, "g");
      idleGroup.innerHTML = `
        <circle cx="270" cy="160" r="8" fill="#2563eb" stroke="#ffffff" stroke-width="3" />
        <text x="270" y="182" text-anchor="middle" fill="#1e40af" font-size="11" font-weight="700">${userLabel}</text>
        <rect x="120" y="255" width="300" height="32" rx="8" fill="#ffffff" stroke="#cfe3d5" />
        <text x="270" y="275" text-anchor="middle" fill="#4f6f5b" font-size="11" font-weight="600">
          Search Nearby or Journey Start &amp; End to show station
        </text>
      `;
      svg.appendChild(idleGroup);
      mapDiv.innerHTML = "";
      mapDiv.appendChild(svg);
      return;
    }

    const station = visibleStations[0];
    const stnX = station.mapX || 270;
    const stnY = station.mapY || 155;

    if (state.search.mode === "journey") {
      const startX = 85;
      const startY = 245;
      const endX = 455;
      const endY = 75;
      const startLabel = escapeHtml(truncateMapLabel(state.search.start));
      const endLabel = escapeHtml(truncateMapLabel(state.search.end));

      const routeLayer = document.createElementNS(svgNS, "g");
      routeLayer.innerHTML = `
        <path d="M ${startX} ${startY} L ${stnX} ${stnY} L ${endX} ${endY}" fill="none" stroke="#2563eb" stroke-width="4" stroke-dasharray="8 5" />
        <circle cx="${startX}" cy="${startY}" r="9" fill="#2563eb" stroke="#ffffff" stroke-width="2.5" />
        <text x="${startX}" y="${startY + 4}" text-anchor="middle" fill="#ffffff" font-size="10" font-weight="700">A</text>
        <rect x="${startX - 58}" y="${startY + 14}" width="116" height="20" rx="6" fill="#ffffff" stroke="#bfdbfe" />
        <text x="${startX}" y="${startY + 28}" text-anchor="middle" fill="#1e40af" font-size="10" font-weight="700">Start: ${startLabel}</text>

        <circle cx="${endX}" cy="${endY}" r="9" fill="#dc2626" stroke="#ffffff" stroke-width="2.5" />
        <text x="${endX}" y="${endY + 4}" text-anchor="middle" fill="#ffffff" font-size="10" font-weight="700">B</text>
        <rect x="${endX - 58}" y="${endY - 34}" width="116" height="20" rx="6" fill="#ffffff" stroke="#fecaca" />
        <text x="${endX}" y="${endY - 20}" text-anchor="middle" fill="#991b1b" font-size="10" font-weight="700">End: ${endLabel}</text>
      `;
      svg.appendChild(routeLayer);
    } else {
      const userX = 135;
      const userY = 195;
      const userLabel = state.search.nearbyQuery
        ? escapeHtml(truncateMapLabel(state.search.nearbyQuery))
        : state.location.status === "granted"
          ? "Your Location"
          : "Current Area";

      const nearbyLayer = document.createElementNS(svgNS, "g");
      nearbyLayer.innerHTML = `
        <circle cx="${userX}" cy="${userY}" r="75" fill="#2563eb" fill-opacity="0.06" stroke="#93c5fd" stroke-dasharray="5 5" />
        <line x1="${userX}" y1="${userY}" x2="${stnX}" y2="${stnY}" stroke="#2563eb" stroke-width="2.5" stroke-dasharray="5 5" />
        <circle cx="${userX}" cy="${userY}" r="8" fill="#2563eb" stroke="#ffffff" stroke-width="3" />
        <rect x="${userX - 54}" y="${userY + 13}" width="108" height="20" rx="6" fill="#ffffff" stroke="#bfdbfe" />
        <text x="${userX}" y="${userY + 27}" text-anchor="middle" fill="#1e40af" font-size="10" font-weight="700">${userLabel}</text>
      `;
      svg.appendChild(nearbyLayer);
    }

    // Render ONLY the 1 ESP32 model station pin
    const color = station.availableBays > 0 ? "#10b981" : "#f59e0b";
    const shortName = escapeHtml(station.name.replace("VoltQueue ", ""));

    const g = document.createElementNS(svgNS, "g");
    g.setAttribute("class", "map-pin");
    g.innerHTML = `
      <circle cx="${stnX}" cy="${stnY}" r="18" fill="${color}" fill-opacity="0.24" />
      <circle cx="${stnX}" cy="${stnY}" r="12" fill="${color}" stroke="#ffffff" stroke-width="2.5" />
      <text x="${stnX}" y="${stnY + 4}" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="700">${station.availableBays}</text>
      <rect x="${stnX - 76}" y="${stnY - 38}" width="152" height="22" rx="6" fill="#ffffff" stroke="#059669" stroke-width="1.5" />
      <text x="${stnX}" y="${stnY - 23}" text-anchor="middle" fill="#14261c" font-size="10.5" font-weight="700">
        ${shortName}
      </text>
    `;
    g.addEventListener("click", () => selectStation(station.id));
    svg.appendChild(g);

    mapDiv.innerHTML = "";
    mapDiv.appendChild(svg);
  }

  // ==================== BAY DETAILS MODAL ====================
  function bindModalHandlers() {
    const backdrop = document.getElementById("bayModalBackdrop");
    const close = () => backdrop.classList.add("hidden");

    document.getElementById("modalCloseBtn").addEventListener("click", close);
    document.getElementById("modalCloseFooterBtn").addEventListener("click", close);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close();
    });
  }

  function openBayModal(bay, station) {
    const isAvail = bay.status === "Available";
    const isDemo = Boolean(state.meta.isDemo || station.isDemo);

    document.getElementById("modalBayTitle").textContent = `${station.name} — ${bay.name}`;
    document.getElementById("modalBayBody").innerHTML = `
      <div class="modal-row"><span>Overall Availability</span><strong class="badge ${isAvail ? "badge-available" : "badge-occupied"}">${bay.status}</strong></div>
      <div class="modal-row"><span>Hardware Sensor</span><strong>${escapeHtml(bay.sensorNote || bay.hardwareStatus || bay.status)}</strong></div>
      <div class="modal-row"><span>Software Session</span><strong>${escapeHtml(bay.sessionLabel || "Ready")}</strong></div>
      <div class="modal-row"><span>Data Mode</span><strong>${isDemo ? "Demo Data (Not Live)" : "Live Sensor Feed"}</strong></div>
      <div class="modal-row"><span>Last Updated</span><strong>${state.meta.lastUpdated || "--"}</strong></div>
    `;

    document.getElementById("bayModalBackdrop").classList.remove("hidden");
  }

  // ==================== AUTH, GUEST & PROFILE FLOW ====================
  function bindAuthHandlers() {
    const tabLogin = document.getElementById("tabLoginBtn");
    const tabSignup = document.getElementById("tabSignupBtn");
    const loginForm = document.getElementById("loginForm");
    const signupForm = document.getElementById("signupForm");

    tabLogin.addEventListener("click", () => {
      tabLogin.classList.add("active");
      tabSignup.classList.remove("active");
      loginForm.classList.remove("hidden");
      signupForm.classList.add("hidden");
    });

    tabSignup.addEventListener("click", () => {
      tabSignup.classList.add("active");
      tabLogin.classList.remove("active");
      signupForm.classList.remove("hidden");
      loginForm.classList.add("hidden");
    });

    loginForm.addEventListener("submit", handleLoginSubmit);
    signupForm.addEventListener("submit", handleSignupSubmit);

    signupAutocomplete = createCarAutocomplete({
      rootEl: document.getElementById("signupCarAutocomplete"),
      inputEl: document.getElementById("signupVehicle"),
      dropdownEl: document.getElementById("signupCarDropdown"),
      clearBtn: document.getElementById("signupCarClearBtn"),
      allowManualFallback: false,
      idPrefix: "signup-car",
      onSelect: (car) => {
        state.signupSelectedCar = {
          carId: car.carId,
          manufacturer: car.manufacturer,
          model: car.model,
          variant: car.variant || "",
          batteryCapacityKwh: car.batteryCapacityKwh,
          isManual: false
        };
        renderSignupSelectedCarChip();
      },
      onClear: () => {
        state.signupSelectedCar = null;
        renderSignupSelectedCarChip();
      }
    });
    renderSignupSelectedCarChip();

    document.getElementById("exploreGuestBtn").addEventListener("click", () => {
      saveUser(null);
      setGuestMode(true);
      resetStationSearch();
      switchSection("stations");
      renderProfileSection();
      showToast("Exploring VoltQueue as Guest");
    });

    document.getElementById("guestToLoginBtn").addEventListener("click", () => {
      setGuestMode(false);
      resetStationSearch();
      switchSection("auth");
    });

    document.getElementById("logoutBtn").addEventListener("click", async () => {
      stopRealtimeSubscriptions();
      try {
        await window.FirebaseSensorService.logout();
      } catch {
        // Proceed with local sign-out cleanup even if network signOut fails
      }
      saveUser(null);
      setGuestMode(false);
      state.signupSelectedCar = null;
      state.isChangingCar = false;
      state.carSession.selectedCar = null;
      state.carSession.chargingEstimate = null;
      saveCarSession();
      if (signupAutocomplete) {
        signupAutocomplete.clearInput();
      }
      if (estimatorAutocomplete) {
        estimatorAutocomplete.clearInput();
      }
      renderSignupSelectedCarChip();
      renderCarEstimator();
      renderDashboard();
      resetStationSearch();
      switchSection("auth");
      renderProfileSection();
      showToast("Logged out");
    });

    document.getElementById("profileForm").addEventListener("submit", handleProfileSave);
  }

  function renderSignupSelectedCarChip() {
    const chip = document.getElementById("signupSelectedCarChip");
    if (!chip) return;

    const car = state.signupSelectedCar;
    if (!car) {
      chip.classList.add("hidden");
      chip.innerHTML = "";
      return;
    }

    const variantPart = car.variant ? ` (${escapeHtml(car.variant)})` : "";
    const capPart = car.batteryCapacityKwh != null ? ` &bull; ${car.batteryCapacityKwh} kWh` : "";
    chip.classList.remove("hidden");
    chip.innerHTML = `
      <span>Selected: <strong>${escapeHtml(car.manufacturer)} ${escapeHtml(car.model)}${variantPart}</strong>${capPart}</span>
      <button type="button" class="link-btn" id="signupChipRemoveBtn">Remove</button>
    `;
    document.getElementById("signupChipRemoveBtn").addEventListener("click", () => {
      state.signupSelectedCar = null;
      if (signupAutocomplete) {
        signupAutocomplete.clearInput();
      }
      renderSignupSelectedCarChip();
    });
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;

    const emailErr = document.getElementById("loginEmailError");
    const passErr = document.getElementById("loginPasswordError");
    const formErr = document.getElementById("loginFormError");
    emailErr.textContent = "";
    passErr.textContent = "";
    formErr.classList.add("hidden");

    let valid = true;
    if (!isValidEmail(email)) {
      emailErr.textContent = "Please enter a valid email address.";
      valid = false;
    }
    if (password.length < 6) {
      passErr.textContent = "Password must be at least 6 characters.";
      valid = false;
    }
    if (!valid) return;

    const submitBtn = e.target.querySelector('button[type="submit"]');
    const originalBtnText = submitBtn ? submitBtn.textContent : "Sign In";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Signing In...";
    }

    isAuthSubmitting = true;
    try {
      const res = await window.FirebaseSensorService.login(email, password);
      saveUser(res.user);
      await hydrateSelectedCarFromUser(res.user);
      startRealtimeSubscriptions(true);
      loadAppState(true);
      resetStationSearch();
      switchSection("stations");
      renderCarEstimator();
      renderDashboard();
      renderProfileSection();
      showToast(`Welcome back, ${res.user.name}!`);
    } catch (err) {
      formErr.textContent = err.message || "Unable to sign in. Please try again.";
      formErr.classList.remove("hidden");
    } finally {
      isAuthSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalBtnText;
      }
    }
  }

  async function handleSignupSubmit(e) {
    e.preventDefault();
    const name = document.getElementById("signupName").value.trim();
    const email = document.getElementById("signupEmail").value.trim();
    const vehicle = document.getElementById("signupVehicle").value.trim() || "EV Vehicle";
    const password = document.getElementById("signupPassword").value;
    const confirm = document.getElementById("signupConfirm").value;

    const nameErr = document.getElementById("signupNameError");
    const emailErr = document.getElementById("signupEmailError");
    const passErr = document.getElementById("signupPasswordError");
    const confErr = document.getElementById("signupConfirmError");
    const formErr = document.getElementById("signupFormError");

    nameErr.textContent = "";
    emailErr.textContent = "";
    passErr.textContent = "";
    confErr.textContent = "";
    formErr.classList.add("hidden");

    let valid = true;
    if (name.length < 2) {
      nameErr.textContent = "Please enter your full name.";
      valid = false;
    }
    if (!isValidEmail(email)) {
      emailErr.textContent = "Please enter a valid email address.";
      valid = false;
    }
    if (password.length < 6) {
      passErr.textContent = "Password must be at least 6 characters.";
      valid = false;
    }
    if (password !== confirm) {
      confErr.textContent = "Passwords do not match.";
      valid = false;
    }
    if (!valid) return;

    const submitBtn = e.target.querySelector('button[type="submit"]');
    const originalBtnText = submitBtn ? submitBtn.textContent : "Create Account";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Creating Account...";
    }

    isAuthSubmitting = true;
    try {
      const res = await window.FirebaseSensorService.signup({ name, email, vehicle, password });
      saveUser(res.user);
      startRealtimeSubscriptions(true);
      loadAppState(true);
      if (state.signupSelectedCar) {
        state.carSession.selectedCar = state.signupSelectedCar;
        recomputeChargingIfReady();
        saveCarSession();
        syncSelectedCarToProfile(state.carSession.selectedCar, state.carSession.chargerType);
        renderCarEstimator();
        renderDashboard();
      }
      resetStationSearch();
      switchSection("stations");
      renderProfileSection();
      showToast(`Welcome to VoltQueue, ${res.user.name}!`);
    } catch (err) {
      formErr.textContent = err.message || "Unable to create account. Please try again.";
      formErr.classList.remove("hidden");
    } finally {
      isAuthSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalBtnText;
      }
    }
  }

  async function handleProfileSave(e) {
    e.preventDefault();
    if (!state.user) return;

    const updated = {
      ...state.user,
      vehicle: document.getElementById("profileVehicleInput").value.trim() || "EV Vehicle",
      connector: document.getElementById("profileConnectorSelect").value
    };

    window.FirebaseSensorService.saveProfilePreferences(updated);

    if (!updated.uid) {
      try {
        const res = await window.EVApi.updateProfile(updated);
        saveUser(res.user || updated);
      } catch {
        saveUser(updated);
      }
    } else {
      saveUser(updated);
    }

    renderProfileSection();
    showToast("Profile preferences saved");
  }

  function renderProfileSection() {
    const guestCard = document.getElementById("guestProfileCard");
    const profileContainer = document.getElementById("profileContainer");
    const navProfileBtn = document.getElementById("navProfileBtn");
    if (!guestCard || !profileContainer || !navProfileBtn) return;

    if (state.user) {
      guestCard.classList.add("hidden");
      profileContainer.classList.remove("hidden");
      const displayName = state.user.name || "EV Driver";
      navProfileBtn.textContent = `Profile (${displayName.split(" ")[0]})`;

      const initials = displayName
        .split(" ")
        .map((p) => p[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();

      const avatarEl = document.getElementById("profileAvatar");
      const nameEl = document.getElementById("profileNameDisplay");
      const emailEl = document.getElementById("profileEmailDisplay");
      const vehicleEl = document.getElementById("profileVehicleInput");
      const connEl = document.getElementById("profileConnectorSelect");
      if (avatarEl) avatarEl.textContent = initials || "EV";
      if (nameEl) nameEl.textContent = displayName;
      if (emailEl) emailEl.textContent = state.user.email || "";
      if (vehicleEl) vehicleEl.value = state.user.vehicle || "";
      if (connEl) connEl.value = state.user.connector || "CCS2 (DC Fast)";

      const dataBadge = document.getElementById("profileDataBadge");
      const sensorStatus = document.getElementById("profileSensorStatus");

      const isLive = Boolean(
        state.meta.iotConnected && !state.meta.isDemo
      );

      if (dataBadge && sensorStatus) {
        if (isLive) {
          dataBadge.textContent = "ESP32 Live";
          dataBadge.className = "badge badge-available";

          sensorStatus.textContent =
            "Connected to ESP32. Receiving live sensor readings.";
        } else {
          dataBadge.textContent = "Demo / Offline";
          dataBadge.className = "badge badge-sample";

          sensorStatus.textContent =
            "Live ESP32 sensor connection is not currently active.";
        }
      }

      const locEl = document.getElementById("profileLocationStatus");
      if (locEl) locEl.textContent = state.location.message;
    } else if (state.isGuest) {
      guestCard.classList.remove("hidden");
      profileContainer.classList.add("hidden");
      navProfileBtn.textContent = "Guest / Sign In";
    } else {
      guestCard.classList.add("hidden");
      profileContainer.classList.add("hidden");
      navProfileBtn.textContent = "Profile";
    }
  }

  // ==================== UTILITIES ====================
  let toastTimer = null;
  function showToast(message) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove("show");
    }, 2600);
  }
})();
