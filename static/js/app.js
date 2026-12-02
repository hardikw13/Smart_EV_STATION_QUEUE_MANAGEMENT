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
    activeSection: "auth",
    user: loadSavedUser(),
    isGuest: loadGuestMode(),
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
      end: ""
    }
  };

  let isAuthSubmitting = false;

  // ==================== INITIALIZATION ====================
  document.addEventListener("DOMContentLoaded", () => {
    bindNavigation();
    bindAuthHandlers();
    bindStationHandlers();
    bindModalHandlers();

    // User flow: after login/guest, open station search + map directly
    if (state.user || state.isGuest) {
      state.activeSection = "stations";
    } else {
      state.activeSection = "auth";
    }

    // Keep UI synced with Firebase Auth session state
    window.FirebaseSensorService.onAuthStateChanged((fbUser) => {
      if (isAuthSubmitting) return;

      if (fbUser) {
        saveUser(fbUser);
        if (state.activeSection === "auth") {
          switchSection("stations");
        }
        renderProfileSection();
      } else if (!state.isGuest && state.user) {
        saveUser(null);
        if (state.activeSection !== "auth") {
          switchSection("auth");
        }
        renderProfileSection();
      }
    });

    loadAppState();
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

  async function loadAppState() {
    const data = await window.FirebaseSensorService.loadStationState();
    state.meta = data.meta || state.meta;
    state.stations = data.stations || [];

    if (!state.stations.some((s) => s.id === state.selectedStationId) && state.stations.length > 0) {
      state.selectedStationId = state.stations[0].id;
    }

    renderAll();
  }

  function getSelectedStation() {
    return state.stations.find((s) => s.id === state.selectedStationId) || state.stations[0];
  }

  function getModelStation() {
    return (
      state.stations.find((s) => s.isModelStation || s.id === "stn-1") ||
      state.stations[0] ||
      null
    );
  }

  function getSearchedStations() {
    if (!state.search.hasSearched) return [];
    const modelStation = getModelStation();
    return modelStation ? [modelStation] : [];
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
    if (sectionName === "stations" && state.location.status === "idle") {
      requestUserLocation();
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
    renderStationsSection();
    renderProfileSection();
  }

  function renderDataSourceBanner() {
    const banner = document.getElementById("dataSourceBanner");
    const dot = document.getElementById("sourceDot");
    const label = document.getElementById("sourceLabel");
    const syncText = document.getElementById("lastSyncText");

    const isLive = Boolean(state.meta.firebaseConfigured || state.meta.iotConnected);

    if (isLive) {
      banner.classList.add("live-iot");
      dot.className = "dot-indicator live";
      label.innerHTML = state.meta.firebaseConfigured
        ? "<strong>Live ESP32 Data:</strong> Connected to Firebase station feed."
        : "<strong>Live ESP32 Data:</strong> Receiving ESP32 sensor updates.";
    } else {
      banner.classList.remove("live-iot");
      dot.className = "dot-indicator sample";
      label.innerHTML =
        "<strong>DEMO DATA:</strong> Showing sample ESP32 model values until live ESP32 / Firebase is connected.";
    }

    syncText.textContent = `Last updated: ${state.meta.lastUpdated || "--"}`;
  }

  function renderDashboard() {
    const station = getSelectedStation();
    if (!station) return;

    const isDemo = Boolean(state.meta.isDemo || station.isDemo);
    document.getElementById("dashboardStationTitle").textContent = station.name;
    document.getElementById("dashboardDemoBadge").classList.toggle("hidden", !isDemo);
    document.getElementById("dashboardStationSubtitle").textContent =
      `${station.totalBays} Charging Bays • Last updated: ${state.meta.lastUpdated || "--"}`;

    document.getElementById("kpiAvailable").textContent = `${station.availableBays} / ${station.totalBays}`;
    document.getElementById("kpiOccupied").textContent = `${station.occupiedBays} / ${station.totalBays}`;
    document.getElementById("kpiQueueCount").textContent = String(station.queueCount);
    document.getElementById("kpiWaitTime").textContent = station.waitLabel;

    document.getElementById("summaryQueueCount").textContent =
      station.queueCount === 1 ? "1 vehicle waiting" : `${station.queueCount} vehicles waiting`;
    document.getElementById("summaryWaitLabel").textContent = station.waitLabel;
    document.getElementById("queueMethodBadge").textContent = isDemo ? "Sensor-Detected (Demo)" : "Sensor-Detected";

    // Render 2 Bay Cards (Bay 1 and Bay 2)
    const baysGrid = document.getElementById("baysGrid");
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
            <div class="bay-power">${isAvail ? "Ready for Charging" : "Currently in Use"}</div>
            <div class="bay-connector">${bay.sensorState || (isDemo ? "Demo sensor reading" : "Sensor reading")}</div>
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

    renderDashboardStationSummary(station, isDemo);
  }

  function renderDashboardStationSummary(station, isDemo) {
    const el = document.getElementById("dashboardStationSummary");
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

    document.getElementById("searchNearbyBtn").addEventListener("click", () => {
      const nearbyInput = document.getElementById("nearbyLocationInput");
      const query = nearbyInput.value.trim();
      clearSearchError();

      if (!query && state.location.status === "idle") {
        requestUserLocation(false);
      }

      const modelStation = getModelStation();
      if (modelStation) {
        state.selectedStationId = modelStation.id;
      }

      state.search = {
        hasSearched: true,
        mode: "nearby",
        nearbyQuery: query,
        start: "",
        end: ""
      };

      renderStationsSection();
      renderDashboard();
      showToast("Found 1 ESP32 model station nearby");
    });

    document.getElementById("journeySearchForm").addEventListener("submit", (e) => {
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
      const modelStation = getModelStation();
      if (modelStation) {
        state.selectedStationId = modelStation.id;
      }

      state.search = {
        hasSearched: true,
        mode: "journey",
        nearbyQuery: "",
        start,
        end
      };

      renderStationsSection();
      renderDashboard();
      showToast("Found 1 ESP32 model station on your journey");
    });

    document.getElementById("fillStartGpsBtn").addEventListener("click", () => {
      const startInput = document.getElementById("journeyStartInput");
      if (state.location.coords) {
        startInput.value = `My Location (${state.location.coords.lat}, ${state.location.coords.lng})`;
      } else {
        startInput.value = "My Current Location";
        requestUserLocation(true);
      }
      clearSearchError();
    });

    document.getElementById("resetSearchBtn").addEventListener("click", () => {
      resetStationSearch();
    });
  }

  function resetStationSearch() {
    state.search = {
      hasSearched: false,
      mode: null,
      nearbyQuery: "",
      start: "",
      end: ""
    };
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

  function requestUserLocation(showFeedback = false) {
    if (!("geolocation" in navigator)) {
      state.location = {
        status: "unsupported",
        coords: null,
        message: "Browser location is not supported here. You can still search Nearby or Journey Start & End."
      };
      renderLocationStatus();
      renderProfileSection();
      return;
    }

    state.location = {
      status: "requesting",
      coords: state.location.coords,
      message: "Requesting browser location permission..."
    };
    renderLocationStatus();

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = position.coords.latitude.toFixed(4);
        const lng = position.coords.longitude.toFixed(4);
        state.location = {
          status: "granted",
          coords: { lat, lng },
          message: `Location active (${lat}, ${lng}). Ready to show our ESP32 model station.`
        };
        const startInput = document.getElementById("journeyStartInput");
        if (startInput && startInput.value === "My Current Location") {
          startInput.value = `My Location (${lat}, ${lng})`;
        }
        renderLocationStatus();
        renderFallbackMap();
        renderProfileSection();
        if (showFeedback) showToast("Location permission granted");
      },
      () => {
        state.location = {
          status: "denied",
          coords: null,
          message: "Location permission was denied or unavailable. You can search by area or Journey Start & End."
        };
        renderLocationStatus();
        renderFallbackMap();
        renderProfileSection();
        if (showFeedback) showToast("Location unavailable — search manually or by journey");
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  }

  function renderLocationStatus() {
    const bar = document.getElementById("locationStatusBar");
    const text = document.getElementById("locationStatusText");
    bar.classList.remove("granted", "denied");

    if (state.search.hasSearched) {
      bar.classList.add("granted");
      if (state.search.mode === "journey") {
        text.textContent = `Showing 1 ESP32 model station along journey: ${state.search.start} → ${state.search.end}`;
      } else {
        const areaText = state.search.nearbyQuery
          ? `near "${state.search.nearbyQuery}"`
          : state.location.coords
            ? `near your location (${state.location.coords.lat}, ${state.location.coords.lng})`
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
    mapNotice.classList.toggle("hidden", !isGlobalDemo && state.meta.iotConnected);
    mapBadge.textContent = state.meta.iotConnected ? "ESP32 Live Map" : "ESP32 Model Map";

    const detailCard = document.getElementById("selectedStationCard");
    const listEl = document.getElementById("stationList");
    const countBadge = document.getElementById("nearbyCountBadge");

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

    const isDemo = Boolean(state.meta.isDemo || station.isDemo);
    const matchContext =
      state.search.mode === "journey"
        ? `Journey route: ${escapeHtml(state.search.start)} → ${escapeHtml(state.search.end)}`
        : state.search.nearbyQuery
          ? `Nearby area: ${escapeHtml(state.search.nearbyQuery)}`
          : "Nearby current location";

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

    // Strictly 1 station shown after search (ESP32 model station)
    countBadge.textContent = "1 ESP32 Station";
    listEl.innerHTML = "";

    const item = document.createElement("div");
    item.className = "station-list-item selected";
    item.innerHTML = `
      <div>
        <strong>${escapeHtml(station.name)}</strong>
        <div class="queue-sub">ESP32 Model &bull; ${station.queueCount} in queue &bull; ${escapeHtml(station.waitLabel)}</div>
      </div>
      <span class="badge ${station.availableBays > 0 ? "badge-available" : "badge-occupied"}">
        ${station.availableBays}/${station.totalBays} Free
      </span>
    `;
    item.addEventListener("click", () => selectStation(station.id));
    listEl.appendChild(item);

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

  function renderFallbackMap() {
    const mapDiv = document.getElementById("fallbackMap");
    const svgNS = "http://www.w3.org/2000/svg";

    const svg = document.createElementNS(svgNS, "svg");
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
      <div class="modal-row"><span>Status</span><strong class="badge ${isAvail ? "badge-available" : "badge-occupied"}">${bay.status}</strong></div>
      <div class="modal-row"><span>Sensor Reading</span><strong>${bay.sensorState || (isDemo ? "Demo reading" : "Sensor active")}</strong></div>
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
      try {
        await window.FirebaseSensorService.logout();
      } catch {
        // Proceed with local sign-out cleanup even if network signOut fails
      }
      saveUser(null);
      setGuestMode(false);
      resetStationSearch();
      switchSection("auth");
      renderProfileSection();
      showToast("Logged out");
    });

    document.getElementById("profileForm").addEventListener("submit", handleProfileSave);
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
      resetStationSearch();
      switchSection("stations");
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

    if (state.user) {
      guestCard.classList.add("hidden");
      profileContainer.classList.remove("hidden");
      navProfileBtn.textContent = `Profile (${state.user.name.split(" ")[0]})`;

      const initials = state.user.name
        .split(" ")
        .map((p) => p[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();

      document.getElementById("profileAvatar").textContent = initials || "EV";
      document.getElementById("profileNameDisplay").textContent = state.user.name;
      document.getElementById("profileEmailDisplay").textContent = state.user.email;
      document.getElementById("profileVehicleInput").value = state.user.vehicle || "";
      document.getElementById("profileConnectorSelect").value = state.user.connector || "CCS2 (DC Fast)";

      const dataBadge = document.getElementById("profileDataBadge");
      const sensorStatus = document.getElementById("profileSensorStatus");
      if (state.meta.firebaseConfigured) {
        dataBadge.textContent = "Firebase Live";
        dataBadge.className = "badge badge-available";
        sensorStatus.textContent = "Connected to Firebase sensor feed.";
      } else {
        dataBadge.textContent = "Demo Mode";
        dataBadge.className = "badge badge-sample";
        sensorStatus.textContent =
          "Currently displaying demo data. Firebase is not configured yet (planned flow: ESP32 sensors → Firebase / API → VoltQueue).";
      }

      document.getElementById("profileLocationStatus").textContent = state.location.message;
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
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove("show");
    }, 2600);
  }
})();
