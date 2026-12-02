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
      message: "Location access helps show nearby stations once live station coordinates are configured."
    }
  };

  // ==================== INITIALIZATION ====================
  document.addEventListener("DOMContentLoaded", () => {
    bindNavigation();
    bindAuthHandlers();
    bindStationHandlers();
    bindModalHandlers();

    // User flow: show Login / Sign Up as initial screen unless already signed in or in guest mode
    if (state.user || state.isGuest) {
      state.activeSection = "dashboard";
    } else {
      state.activeSection = "auth";
    }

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
        switchSection("dashboard");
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
        ? "<strong>Live Sensor Data:</strong> Connected to Firebase station feed."
        : "<strong>Live Sensor Data:</strong> Receiving NodeMCU sensor updates.";
    } else {
      banner.classList.remove("live-iot");
      dot.className = "dot-indicator sample";
      label.innerHTML =
        "<strong>DEMO DATA:</strong> Showing sample station &amp; sensor values. Firebase is not connected yet.";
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

  // ==================== NEARBY STATIONS & MAP ====================
  function bindStationHandlers() {
    document.getElementById("requestLocationBtn").addEventListener("click", () => {
      requestUserLocation(true);
    });
  }

  function requestUserLocation(showFeedback = false) {
    if (!("geolocation" in navigator)) {
      state.location = {
        status: "unsupported",
        coords: null,
        message: "Browser location is not supported here. Showing demo station map."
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
          message: `Location access granted (${lat}, ${lng}). Displaying demo stations because live station GPS coordinates are not configured yet.`
        };
        renderLocationStatus();
        renderFallbackMap();
        renderProfileSection();
        if (showFeedback) showToast("Location permission granted");
      },
      () => {
        state.location = {
          status: "denied",
          coords: null,
          message: "Location permission was denied or unavailable. Showing demo station map."
        };
        renderLocationStatus();
        renderFallbackMap();
        renderProfileSection();
        if (showFeedback) showToast("Location unavailable — showing demo stations");
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  }

  function renderLocationStatus() {
    const bar = document.getElementById("locationStatusBar");
    const text = document.getElementById("locationStatusText");
    bar.classList.remove("granted", "denied");

    if (state.location.status === "granted") {
      bar.classList.add("granted");
    } else if (state.location.status === "denied" || state.location.status === "unsupported") {
      bar.classList.add("denied");
    }

    text.textContent = state.location.message;
  }

  function renderStationsSection() {
    const station = getSelectedStation();
    if (!station) return;

    const isDemo = Boolean(state.meta.isDemo || station.isDemo);
    document.getElementById("stationsDemoBadge").classList.toggle("hidden", !isDemo);
    renderLocationStatus();

    // Map config / demo fallback alert
    const mapNotice = document.getElementById("mapConfigNotice");
    const mapBadge = document.getElementById("mapStatusBadge");
    const showFallbackNotice = !state.meta.mapConfigured || isDemo;
    mapNotice.classList.toggle("hidden", !showFallbackNotice);
    mapBadge.textContent = state.meta.mapConfigured ? "Map Ready" : "Demo Fallback Map";

    // Selected Station Details card
    const detailCard = document.getElementById("selectedStationCard");
    detailCard.innerHTML = `
      <div class="card-header">
        <div>
          <h3>${station.name}</h3>
        </div>
        <span class="badge ${station.availableBays > 0 ? "badge-available" : "badge-occupied"}">
          ${station.availableBays} / ${station.totalBays} Available
        </span>
      </div>
      <div class="card-body">
        <p class="muted small-note">${station.location}</p>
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
            <strong>${station.waitLabel}</strong>
          </div>
        </div>
        <p class="tiny-note muted" style="margin-top: 12px;">
          Last updated: ${state.meta.lastUpdated || "--"} &bull; ${isDemo ? "Demo data (not live)" : "Live sensor data"}
        </p>
        <button class="btn btn-primary btn-sm" id="selectStationDashboardBtn" style="margin-top: 8px;">
          Open Station on Dashboard
        </button>
      </div>
    `;

    document.getElementById("selectStationDashboardBtn").addEventListener("click", () => {
      switchSection("dashboard");
    });

    // Nearby stations list
    const listEl = document.getElementById("stationList");
    document.getElementById("nearbyCountBadge").textContent = `${state.stations.length} ${isDemo ? "Demo " : ""}Stations`;
    listEl.innerHTML = "";

    state.stations.forEach((s) => {
      const item = document.createElement("div");
      item.className = `station-list-item ${s.id === station.id ? "selected" : ""}`;
      item.innerHTML = `
        <div>
          <strong>${s.name}</strong>
          <div class="queue-sub">${s.queueCount} in queue &bull; ${s.waitLabel}</div>
        </div>
        <span class="badge ${s.availableBays > 0 ? "badge-available" : "badge-occupied"}">
          ${s.availableBays}/${s.totalBays} Free
        </span>
      `;
      item.addEventListener("click", () => selectStation(s.id));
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

  function renderFallbackMap() {
    const mapDiv = document.getElementById("fallbackMap");
    const svgNS = "http://www.w3.org/2000/svg";

    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 540 320");
    svg.setAttribute("aria-label", "Demo nearby EV charging stations map");

    const userLabel =
      state.location.status === "granted" ? "Your Location (Active)" : "Your Location (Demo)";

    svg.innerHTML = `
      <rect width="540" height="320" fill="#eef6f0" />
      <path d="M0 95 H540 M0 220 H540 M150 0 V320 M360 0 V320" stroke="#ffffff" stroke-width="14" />
      <path d="M40 30 L500 290" stroke="#ffffff" stroke-width="10" stroke-dasharray="10 6" />
      <rect x="20" y="20" width="110" height="50" rx="8" fill="#d9ecdf" />
      <rect x="195" y="130" width="140" height="60" rx="10" fill="#d9ecdf" />
      <text x="265" y="150" text-anchor="middle" fill="#4f6f5b" font-size="11" font-weight="600">Demo Map Area</text>
      <circle cx="265" cy="170" r="8" fill="#2563eb" stroke="#ffffff" stroke-width="3" />
      <text x="265" y="192" text-anchor="middle" fill="#1e40af" font-size="10.5" font-weight="700">${userLabel}</text>
    `;

    state.stations.forEach((s) => {
      const isSelected = s.id === state.selectedStationId;
      const color = s.availableBays > 0 ? "#10b981" : "#f59e0b";
      const shortName = s.name.replace("VoltQueue ", "");

      const g = document.createElementNS(svgNS, "g");
      g.setAttribute("class", "map-pin");
      g.innerHTML = `
        <circle cx="${s.mapX}" cy="${s.mapY}" r="${isSelected ? 18 : 14}" fill="${color}" fill-opacity="0.22" />
        <circle cx="${s.mapX}" cy="${s.mapY}" r="${isSelected ? 11 : 9}" fill="${color}" stroke="#ffffff" stroke-width="2.5" />
        <text x="${s.mapX}" y="${s.mapY + 4}" text-anchor="middle" fill="#ffffff" font-size="10" font-weight="700">${s.availableBays}</text>
        <rect x="${s.mapX - 66}" y="${s.mapY - 34}" width="132" height="20" rx="6" fill="#ffffff" stroke="${isSelected ? "#059669" : "#cfe3d5"}" />
        <text x="${s.mapX}" y="${s.mapY - 20}" text-anchor="middle" fill="#14261c" font-size="10" font-weight="700">
          ${shortName}
        </text>
      `;
      g.addEventListener("click", () => selectStation(s.id));
      svg.appendChild(g);
    });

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
      switchSection("dashboard");
      renderProfileSection();
      showToast("Exploring VoltQueue as Guest");
    });

    document.getElementById("guestToLoginBtn").addEventListener("click", () => {
      setGuestMode(false);
      switchSection("auth");
    });

    document.getElementById("logoutBtn").addEventListener("click", () => {
      saveUser(null);
      setGuestMode(false);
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

    try {
      const res = await window.EVApi.login(email, password);
      saveUser(res.user);
      switchSection("dashboard");
      renderProfileSection();
      showToast(`Welcome back, ${res.user.name}!`);
    } catch (err) {
      if (err.message.includes("Failed to fetch")) {
        saveUser({
          name: email.split("@")[0],
          email,
          vehicle: "EV Vehicle",
          connector: "CCS2 (DC Fast)"
        });
        switchSection("dashboard");
        renderProfileSection();
        showToast("Signed in (Offline Demo Mode)");
      } else {
        formErr.textContent = err.message;
        formErr.classList.remove("hidden");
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

    try {
      const res = await window.EVApi.signup({ name, email, vehicle, password });
      saveUser(res.user);
      switchSection("dashboard");
      renderProfileSection();
      showToast(`Welcome to VoltQueue, ${res.user.name}!`);
    } catch (err) {
      if (err.message.includes("Failed to fetch")) {
        saveUser({ name, email, vehicle, connector: "CCS2 (DC Fast)" });
        switchSection("dashboard");
        renderProfileSection();
        showToast("Account created (Offline Demo Mode)");
      } else {
        formErr.textContent = err.message;
        formErr.classList.remove("hidden");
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

    try {
      const res = await window.EVApi.updateProfile(updated);
      saveUser(res.user || updated);
    } catch {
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
          "Currently displaying demo data. Firebase is not configured yet (planned flow: NodeMCU sensors → Firebase → VoltQueue).";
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
