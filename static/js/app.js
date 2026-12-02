/**
 * app.js
 * ---------------------------------------------------------
 * Frontend controller for the EV Smart Charging Queue
 * Management System. Handles navigation, rendering, modals,
 * interactive SVG map, M/M/4 sliders, and account forms.
 */

(function () {
  const STORAGE_USER_KEY = "voltqueue_demo_user";
  const STORAGE_TICKET_KEY = "voltqueue_user_ticket";

  const state = {
    meta: {
      dataSource: "sample",
      iotConnected: false,
      dbConnected: false,
      lastUpdated: "--"
    },
    stations: [],
    selectedStationId: "stn-1",
    activeSection: "dashboard",
    user: loadSavedUser(),
    userTicket: loadSavedTicket(), // { stationId, ticketId }
    customRates: null // { arrivalRate, serviceRate } when user moves sliders
  };

  // ==================== INITIALIZATION ====================
  document.addEventListener("DOMContentLoaded", () => {
    bindNavigation();
    bindAuthHandlers();
    bindQueueHandlers();
    bindModalHandlers();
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

  function loadSavedTicket() {
    try {
      const raw = localStorage.getItem(STORAGE_TICKET_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveUser(user) {
    state.user = user;
    if (user) {
      localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(STORAGE_USER_KEY);
    }
  }

  function saveTicket(ticket) {
    state.userTicket = ticket;
    if (ticket) {
      localStorage.setItem(STORAGE_TICKET_KEY, JSON.stringify(ticket));
    } else {
      localStorage.removeItem(STORAGE_TICKET_KEY);
    }
  }

  async function loadAppState() {
    const data = await window.EVApi.getState();
    state.meta = data.meta || state.meta;
    state.stations = data.stations || [];

    // Keep selected station valid
    if (!state.stations.some((s) => s.id === state.selectedStationId) && state.stations.length > 0) {
      state.selectedStationId = state.stations[0].id;
    }

    // Re-sync local user ticket if backend reset or ticket no longer exists
    if (state.userTicket) {
      const stn = state.stations.find((s) => s.id === state.userTicket.stationId);
      const exists = stn && stn.queue.some((q) => q.ticketId === state.userTicket.ticketId);
      if (!exists && data.fromBackend) {
        saveTicket(null);
      }
    }

    renderAll();
  }

  function getSelectedStation() {
    return state.stations.find((s) => s.id === state.selectedStationId) || state.stations[0];
  }

  // ==================== NAVIGATION ====================
  function bindNavigation() {
    const navToggle = document.getElementById("navToggle");
    const navLinks = document.getElementById("navLinks");

    navToggle.addEventListener("click", () => {
      const isOpen = navLinks.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", String(isOpen));
    });

    document.querySelectorAll("[data-section]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        const target = el.getAttribute("data-section");
        switchSection(target);
        navLinks.classList.remove("open");
      });
    });

    document.getElementById("refreshBtn").addEventListener("click", async () => {
      await loadAppState();
      showToast("Station & queue status refreshed");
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
  }

  // ==================== RENDERING ====================
  function renderAll() {
    renderDataSourceBanner();
    renderDashboard();
    renderQueueSection();
    renderStationsSection();
    renderAccountSection();
  }

  function renderDataSourceBanner() {
    const banner = document.getElementById("dataSourceBanner");
    const dot = document.getElementById("sourceDot");
    const label = document.getElementById("sourceLabel");
    const syncText = document.getElementById("lastSyncText");

    const iotConnected = Boolean(state.meta.iotConnected);
    const dbConnected = Boolean(state.meta.dbConnected);

    if (iotConnected) {
      banner.classList.add("live-iot");
      dot.className = "dot-indicator live";
      label.innerHTML = `<strong>IoT Connected:</strong> Receiving NodeMCU sensor updates (${dbConnected ? "PostgreSQL Active" : "In-Memory Storage"}).`;
    } else {
      banner.classList.remove("live-iot");
      dot.className = "dot-indicator sample";
      label.innerHTML = `<strong>Sample Data Mode:</strong> Displaying sample station &amp; sensor data (NodeMCU ${iotConnected ? "connected" : "not connected"}, PostgreSQL ${dbConnected ? "connected" : "not configured"}).`;
    }

    syncText.textContent = `Updated: ${state.meta.lastUpdated || "Just now"}`;
  }

  function renderDashboard() {
    const station = getSelectedStation();
    if (!station) return;

    document.getElementById("dashboardStationTitle").textContent = `${station.name} (${station.bays.length} Charging Bays)`;

    const availableCount = station.bays.filter((b) => b.status === "Available").length;
    const occupiedCount = station.bays.length - availableCount;
    const queueCount = station.queue.length;

    const arrival = state.customRates ? state.customRates.arrivalRate : station.arrivalRate;
    const service = state.customRates ? state.customRates.serviceRate : station.serviceRate;
    const mm4 = window.QueueModel.calculateMM4(arrival, service, queueCount);

    document.getElementById("kpiAvailable").textContent = `${availableCount} / ${station.bays.length}`;
    document.getElementById("kpiOccupied").textContent = `${occupiedCount} / ${station.bays.length}`;
    document.getElementById("kpiQueueCount").textContent = String(queueCount);
    document.getElementById("kpiWaitTime").textContent =
      availableCount > 0 && queueCount === 0 ? "0 min" : `~${mm4.wqMinutes} min`;

    // Render 4 Bay Cards
    const baysGrid = document.getElementById("baysGrid");
    baysGrid.innerHTML = "";

    station.bays.forEach((bay) => {
      const isAvail = bay.status === "Available";
      const card = document.createElement("article");
      card.className = `bay-card ${isAvail ? "available" : "occupied"}`;
      card.setAttribute("tabindex", "0");
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", `${bay.name}, ${bay.status}`);

      card.innerHTML = `
        <div class="bay-top">
          <span class="bay-title">${bay.name}</span>
          <span class="badge ${isAvail ? "badge-available" : "badge-occupied"}">${bay.status}</span>
        </div>
        <div class="bay-visual">
          <div>
            <div class="bay-power">${bay.powerKw} kW</div>
            <div class="bay-connector">${bay.connector}</div>
          </div>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
          </svg>
        </div>
        <div class="bay-meta">
          ${
            isAvail
              ? `<span>Ready for next EV</span><span>IR Sensor: ${bay.irSensorState}</span>`
              : `<span>Vehicle: <strong>${bay.vehicle || "EV Connected"}</strong></span><span>Est. Free in: <strong>~${bay.estRemainingMin} min</strong></span>`
          }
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

    renderUserTicketCard(station, mm4);
    renderDashboardStationSummary(station, availableCount);
  }

  function renderUserTicketCard(station, mm4) {
    const badge = document.getElementById("userTicketBadge");
    const body = document.getElementById("userTicketBody");
    const quickJoinBtn = document.getElementById("quickJoinQueueBtn");

    const userInThisStation =
      state.userTicket &&
      state.userTicket.stationId === station.id &&
      station.queue.findIndex((q) => q.ticketId === state.userTicket.ticketId) !== -1;

    if (userInThisStation) {
      const idx = station.queue.findIndex((q) => q.ticketId === state.userTicket.ticketId);
      const position = idx + 1;
      const estWait = Math.max(5, Math.round(mm4.wqMinutes + idx * (60 / (station.serviceRate * 4))));

      badge.className = "badge badge-available";
      badge.textContent = `Ticket ${state.userTicket.ticketId}`;
      quickJoinBtn.textContent = "View My Queue";
      body.innerHTML = `
        <p>You are <strong>#${position}</strong> in line at <strong>${station.name}</strong>.</p>
        <p class="muted small-note">Estimated wait: <strong>~${estWait} minutes</strong> (based on M/M/4 model).</p>
        <button class="btn btn-outline btn-sm" id="ticketLeaveBtn">Leave Queue</button>
      `;
      document.getElementById("ticketLeaveBtn").addEventListener("click", handleLeaveQueue);
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = "Not in Queue";
      quickJoinBtn.textContent = "Join Queue";
      body.innerHTML = `
        <p class="muted">You are not currently waiting in the charging queue at <strong>${station.name}</strong>.</p>
        <button class="btn btn-primary btn-sm" id="ticketJoinBtn">Join Charging Queue</button>
      `;
      document.getElementById("ticketJoinBtn").addEventListener("click", handleJoinQueue);
    }
  }

  function renderDashboardStationSummary(station, availableCount) {
    const el = document.getElementById("dashboardStationSummary");
    el.innerHTML = `
      <p><strong>${station.name}</strong></p>
      <p class="muted small-note">${station.location}</p>
      <div class="station-detail-grid">
        <div class="detail-chip">
          <span>Availability</span>
          <strong>${availableCount} of ${station.bays.length} Bays Free</strong>
        </div>
        <div class="detail-chip">
          <span>Tariff &amp; Hours</span>
          <strong>${station.tariff} &bull; ${station.hours}</strong>
        </div>
      </div>
    `;
  }

  // ==================== QUEUE & M/M/4 SECTION ====================
  function bindQueueHandlers() {
    document.getElementById("quickJoinQueueBtn").addEventListener("click", () => {
      if (state.userTicket) {
        switchSection("queue");
      } else {
        handleJoinQueue();
      }
    });

    document.getElementById("queueSectionJoinBtn").addEventListener("click", handleJoinQueue);
    document.getElementById("queueSectionLeaveBtn").addEventListener("click", handleLeaveQueue);

    const arrivalSlider = document.getElementById("arrivalRateSlider");
    const serviceSlider = document.getElementById("serviceRateSlider");

    const onSliderChange = async () => {
      const arrival = parseFloat(arrivalSlider.value);
      const service = parseFloat(serviceSlider.value);
      state.customRates = { arrivalRate: arrival, serviceRate: service };
      document.getElementById("arrivalRateValue").textContent = arrival.toFixed(1);
      document.getElementById("serviceRateValue").textContent = service.toFixed(2);
      await updateMm4Display(arrival, service);
      renderDashboard();
    };

    arrivalSlider.addEventListener("input", onSliderChange);
    serviceSlider.addEventListener("input", onSliderChange);

    document.getElementById("resetMm4Btn").addEventListener("click", () => {
      state.customRates = null;
      renderQueueSection();
      renderDashboard();
      showToast("Reset to station sample rates");
    });
  }

  async function handleJoinQueue() {
    const station = getSelectedStation();
    if (!station) return;

    if (state.userTicket) {
      showToast(`You already have ticket ${state.userTicket.ticketId}`);
      return;
    }

    const driverName = state.user ? state.user.name : "Guest EV Driver";
    const vehicle = state.user && state.user.vehicle ? state.user.vehicle : "Sample EV Hatchback";

    const res = await window.EVApi.joinQueue(station.id, vehicle, driverName);
    if (res && res.ticket) {
      saveTicket({ stationId: station.id, ticketId: res.ticket.ticketId });
      await loadAppState();
      showToast(`Joined queue! Your ticket is ${res.ticket.ticketId}`);
      return;
    }

    // Offline fallback if Flask is not running
    const localTicketId = `Q-${Math.floor(400 + Math.random() * 500)}`;
    station.queue.push({
      ticketId: localTicketId,
      vehicle,
      driver: driverName,
      joinedAt: "Just now",
      isUser: true
    });
    saveTicket({ stationId: station.id, ticketId: localTicketId });
    renderAll();
    showToast(`Joined queue (Offline Sample): ${localTicketId}`);
  }

  async function handleLeaveQueue() {
    if (!state.userTicket) return;
    const { stationId, ticketId } = state.userTicket;
    const res = await window.EVApi.leaveQueue(stationId, ticketId);

    if (res && !res.offline) {
      saveTicket(null);
      await loadAppState();
      showToast("You have left the charging queue");
      return;
    }

    // Offline fallback
    const stn = state.stations.find((s) => s.id === stationId);
    if (stn) {
      stn.queue = stn.queue.filter((q) => q.ticketId !== ticketId);
    }
    saveTicket(null);
    renderAll();
    showToast("You have left the charging queue");
  }

  function renderQueueSection() {
    const station = getSelectedStation();
    if (!station) return;

    const queueList = document.getElementById("queueList");
    const countBadge = document.getElementById("queueListCountBadge");
    const joinBtn = document.getElementById("queueSectionJoinBtn");
    const leaveBtn = document.getElementById("queueSectionLeaveBtn");

    countBadge.textContent = `${station.queue.length} Waiting`;

    const hasTicketHere =
      state.userTicket &&
      state.userTicket.stationId === station.id &&
      station.queue.some((q) => q.ticketId === state.userTicket.ticketId);

    joinBtn.classList.toggle("hidden", hasTicketHere);
    leaveBtn.classList.toggle("hidden", !hasTicketHere);

    if (station.queue.length === 0) {
      queueList.innerHTML = `<li class="queue-item"><span class="muted">No vehicles waiting in queue right now.</span></li>`;
    } else {
      queueList.innerHTML = "";
      station.queue.forEach((item, index) => {
        const isYou = state.userTicket && item.ticketId === state.userTicket.ticketId;
        const li = document.createElement("li");
        li.className = `queue-item ${isYou ? "is-you" : ""}`;
        li.innerHTML = `
          <div class="queue-item-left">
            <span class="queue-pos">#${index + 1}</span>
            <div>
              <div class="queue-vehicle">${item.vehicle} ${isYou ? "(You)" : ""}</div>
              <div class="queue-sub">Ticket ${item.ticketId} &bull; ${item.driver}</div>
            </div>
          </div>
          <span class="badge ${isYou ? "badge-available" : "badge-neutral"}">${item.joinedAt}</span>
        `;
        queueList.appendChild(li);
      });
    }

    const arrival = state.customRates ? state.customRates.arrivalRate : station.arrivalRate;
    const service = state.customRates ? state.customRates.serviceRate : station.serviceRate;

    document.getElementById("arrivalRateSlider").value = arrival;
    document.getElementById("serviceRateSlider").value = service;
    document.getElementById("arrivalRateValue").textContent = arrival.toFixed(1);
    document.getElementById("serviceRateValue").textContent = service.toFixed(2);

    updateMm4Display(arrival, service);
  }

  async function updateMm4Display(arrival, service) {
    const station = getSelectedStation();
    const observedQueue = station ? station.queue.length : 0;
    const mm4 = await window.EVApi.calculateMM4(arrival, service, observedQueue);

    const grid = document.getElementById("mm4MetricsGrid");
    grid.innerHTML = `
      <div class="mm4-box">
        <span>Est. Wait in Queue (W<sub>q</sub>)</span>
        <strong>${mm4.wqMinutes} min</strong>
      </div>
      <div class="mm4-box">
        <span>Expected Queue Length (L<sub>q</sub>)</span>
        <strong>${mm4.lq} EVs</strong>
      </div>
      <div class="mm4-box">
        <span>Wait Probability (Erlang-C)</span>
        <strong>${mm4.probWait}%</strong>
      </div>
      <div class="mm4-box">
        <span>Bay Utilization (&rho;)</span>
        <strong>${Math.round(mm4.utilization * 100)}%</strong>
      </div>
    `;

    const note = document.getElementById("mm4StabilityNote");
    note.textContent = mm4.isStable
      ? "System is stable (ρ < 100%)."
      : "High load warning: arrivals exceed 4-bay capacity (ρ ≥ 100%).";
  }

  // ==================== STATIONS & INTERACTIVE SVG MAP ====================
  function renderStationsSection() {
    const station = getSelectedStation();
    if (!station) return;

    const availCount = station.bays.filter((b) => b.status === "Available").length;
    const detailCard = document.getElementById("selectedStationCard");

    detailCard.innerHTML = `
      <div class="card-header">
        <h3>${station.name}</h3>
        <span class="badge ${availCount > 0 ? "badge-available" : "badge-occupied"}">
          ${availCount} / ${station.bays.length} Available
        </span>
      </div>
      <div class="card-body">
        <p class="muted small-note">${station.location}</p>
        <div class="station-detail-grid">
          <div class="detail-chip">
            <span>Distance</span>
            <strong>${station.distanceKm} km away</strong>
          </div>
          <div class="detail-chip">
            <span>Queue Length</span>
            <strong>${station.queue.length} vehicle(s) waiting</strong>
          </div>
          <div class="detail-chip">
            <span>Charging Tariff</span>
            <strong>${station.tariff}</strong>
          </div>
          <div class="detail-chip">
            <span>Operating Hours</span>
            <strong>${station.hours}</strong>
          </div>
        </div>
        <p class="tiny-note muted" style="margin-top: 12px;">
          Connectors: ${station.connectors.join(" • ")}
        </p>
        <button class="btn btn-primary btn-sm" id="selectStationDashboardBtn" style="margin-top: 10px;">
          Open This Station on Dashboard
        </button>
      </div>
    `;

    document.getElementById("selectStationDashboardBtn").addEventListener("click", () => {
      switchSection("dashboard");
    });

    // Nearby stations list
    const listEl = document.getElementById("stationList");
    document.getElementById("nearbyCountBadge").textContent = `${state.stations.length} Stations`;
    listEl.innerHTML = "";

    state.stations.forEach((s) => {
      const free = s.bays.filter((b) => b.status === "Available").length;
      const item = document.createElement("div");
      item.className = `station-list-item ${s.id === station.id ? "selected" : ""}`;
      item.innerHTML = `
        <div>
          <strong>${s.name}</strong>
          <div class="queue-sub">${s.distanceKm} km &bull; ${s.queue.length} in queue</div>
        </div>
        <span class="badge ${free > 0 ? "badge-available" : "badge-occupied"}">${free} Free</span>
      `;
      item.addEventListener("click", () => selectStation(s.id));
      listEl.appendChild(item);
    });

    renderFallbackMap();
  }

  function selectStation(stationId) {
    state.selectedStationId = stationId;
    state.customRates = null;
    renderAll();
    const stn = getSelectedStation();
    showToast(`Selected ${stn.name}`);
  }

  function renderFallbackMap() {
    const mapDiv = document.getElementById("fallbackMap");
    const svgNS = "http://www.w3.org/2000/svg";

    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 540 320");
    svg.setAttribute("aria-label", "Interactive nearby EV charging stations map");

    // Background roads & blocks
    svg.innerHTML = `
      <rect width="540" height="320" fill="#eaf5ee" />
      <path d="M0 95 H540 M0 220 H540 M150 0 V320 M360 0 V320" stroke="#ffffff" stroke-width="14" />
      <path d="M40 30 L500 290" stroke="#ffffff" stroke-width="10" stroke-dasharray="10 6" />
      <rect x="20" y="20" width="105" height="55" rx="8" fill="#d9ecdf" />
      <rect x="180" y="120" width="150" height="75" rx="10" fill="#d9ecdf" />
      <text x="255" y="162" text-anchor="middle" fill="#4f6f5b" font-size="12" font-weight="600">Tech Park Zone</text>
      <!-- Sample User Location Marker -->
      <circle cx="265" cy="160" r="8" fill="#2563eb" stroke="#ffffff" stroke-width="3" />
      <text x="265" y="182" text-anchor="middle" fill="#1e40af" font-size="11" font-weight="700">You (Sample)</text>
    `;

    state.stations.forEach((s) => {
      const free = s.bays.filter((b) => b.status === "Available").length;
      const isSelected = s.id === state.selectedStationId;
      const color = free > 0 ? "#10b981" : "#f59e0b";

      const g = document.createElementNS(svgNS, "g");
      g.setAttribute("class", "map-pin");
      g.innerHTML = `
        <circle cx="${s.mapX}" cy="${s.mapY}" r="${isSelected ? 18 : 14}" fill="${color}" fill-opacity="0.22" />
        <circle cx="${s.mapX}" cy="${s.mapY}" r="${isSelected ? 11 : 9}" fill="${color}" stroke="#ffffff" stroke-width="2.5" />
        <text x="${s.mapX}" y="${s.mapY + 4}" text-anchor="middle" fill="#ffffff" font-size="10" font-weight="700">${free}</text>
        <rect x="${s.mapX - 65}" y="${s.mapY - 34}" width="130" height="20" rx="6" fill="#ffffff" stroke="${isSelected ? "#059669" : "#cfe3d5"}" />
        <text x="${s.mapX}" y="${s.mapY - 20}" text-anchor="middle" fill="#14261c" font-size="10" font-weight="700">
          ${s.name.split("—")[0].trim()}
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
    document.getElementById("modalBayTitle").textContent = `${station.name} — ${bay.name}`;

    document.getElementById("modalBayBody").innerHTML = `
      <div class="modal-row"><span>Status</span><strong class="badge ${isAvail ? "badge-available" : "badge-occupied"}">${bay.status}</strong></div>
      <div class="modal-row"><span>Charger Output</span><strong>${bay.powerKw} kW (${bay.connector})</strong></div>
      <div class="modal-row"><span>IR Sensor (NodeMCU)</span><strong>${bay.irSensorState}</strong></div>
      <div class="modal-row"><span>Connected Vehicle</span><strong>${bay.vehicle || "None"}</strong></div>
      <div class="modal-row"><span>Est. Remaining Time</span><strong>${isAvail ? "Ready immediately" : `~${bay.estRemainingMin} min`}</strong></div>
    `;

    const actionBtn = document.getElementById("modalActionBtn");
    actionBtn.textContent = state.userTicket ? "Go to Queue Status" : "Join Charging Queue";
    actionBtn.onclick = async () => {
      document.getElementById("bayModalBackdrop").classList.add("hidden");
      if (state.userTicket) {
        switchSection("queue");
      } else {
        await handleJoinQueue();
      }
    };

    document.getElementById("bayModalBackdrop").classList.remove("hidden");
  }

  // ==================== ACCOUNT & AUTH FLOW ====================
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
    document.getElementById("logoutBtn").addEventListener("click", () => {
      saveUser(null);
      renderAccountSection();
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
      renderAccountSection();
      showToast(`Welcome back, ${res.user.name}!`);
    } catch (err) {
      // Demo fallback if Flask server isn't running
      if (err.message.includes("Failed to fetch")) {
        saveUser({
          name: email.split("@")[0],
          email,
          vehicle: "Tata Nexon EV",
          connector: "CCS2 (DC Fast)",
          batteryKwh: 40
        });
        renderAccountSection();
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
    const vehicle = document.getElementById("signupVehicle").value.trim() || "Tata Nexon EV";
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
      renderAccountSection();
      showToast(`Account created for ${res.user.name}!`);
    } catch (err) {
      if (err.message.includes("Failed to fetch")) {
        saveUser({ name, email, vehicle, connector: "CCS2 (DC Fast)", batteryKwh: 40 });
        renderAccountSection();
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
      connector: document.getElementById("profileConnectorSelect").value,
      batteryKwh: Number(document.getElementById("profileBatteryInput").value) || 40
    };

    try {
      const res = await window.EVApi.updateProfile(updated);
      saveUser(res.user || updated);
    } catch {
      saveUser(updated);
    }

    renderAccountSection();
    showToast("EV profile updated");
  }

  function renderAccountSection() {
    const authContainer = document.getElementById("authContainer");
    const profileContainer = document.getElementById("profileContainer");
    const navAccountBtn = document.getElementById("navAccountBtn");

    if (state.user) {
      authContainer.classList.add("hidden");
      profileContainer.classList.remove("hidden");
      navAccountBtn.textContent = `Profile (${state.user.name.split(" ")[0]})`;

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
      document.getElementById("profileBatteryInput").value = state.user.batteryKwh || 40;

      document.getElementById("profileIotStatus").innerHTML = state.meta.iotConnected
        ? "Connected: Receiving updates from NodeMCU at <code>POST /api/iot/sensor</code>."
        : "Waiting for NodeMCU data at <code>POST /api/iot/sensor</code>. Currently using sample data.";

      document.getElementById("profileDbStatus").innerHTML = state.meta.dbConnected
        ? "Connected to PostgreSQL database."
        : "Not connected. Using sample data fallback until PostgreSQL is configured.";
    } else {
      authContainer.classList.remove("hidden");
      profileContainer.classList.add("hidden");
      navAccountBtn.textContent = "Login / Sign Up";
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
