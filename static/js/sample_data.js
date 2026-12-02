/**
 * sample_data.js
 * ---------------------------------------------------------
 * Clearly separated SAMPLE DATA for the frontend.
 * Used when:
 *   1) The NodeMCU + IR hardware is not connected yet, or
 *   2) PostgreSQL / Flask backend is not running yet.
 *
 * Real backend responses from static/js/api.js replace this
 * data automatically whenever the Flask API is available.
 */

window.SAMPLE_DATA = {
  meta: {
    dataSource: "sample",
    iotConnected: false,
    dbConnected: false,
    lastUpdated: "Sample Snapshot"
  },

  stations: [
    {
      id: "stn-1",
      name: "GreenGrid EV Hub — Sector 14",
      location: "Plot 12, Sector 14 Tech Park, Main Boulevard",
      distanceKm: 0.8,
      hours: "24/7 Open",
      tariff: "₹14 / kWh",
      connectors: ["CCS2 (50 kW)", "Type 2 (22 kW)"],
      mapX: 165,
      mapY: 145,
      arrivalRate: 6.0, // lambda (vehicles/hour) - sample parameter
      serviceRate: 2.0, // mu per bay (vehicles/hour) - sample parameter
      bays: [
        {
          id: 1,
          name: "Bay 1",
          status: "Occupied",
          powerKw: 50,
          connector: "CCS2 DC Fast",
          vehicle: "Tata Nexon EV",
          estRemainingMin: 18,
          irSensorState: "Vehicle Detected (Sample)"
        },
        {
          id: 2,
          name: "Bay 2",
          status: "Available",
          powerKw: 50,
          connector: "CCS2 DC Fast",
          vehicle: null,
          estRemainingMin: 0,
          irSensorState: "Clear (Sample)"
        },
        {
          id: 3,
          name: "Bay 3",
          status: "Occupied",
          powerKw: 22,
          connector: "Type 2 AC",
          vehicle: "MG ZS EV",
          estRemainingMin: 26,
          irSensorState: "Vehicle Detected (Sample)"
        },
        {
          id: 4,
          name: "Bay 4",
          status: "Available",
          powerKw: 22,
          connector: "Type 2 AC",
          vehicle: null,
          estRemainingMin: 0,
          irSensorState: "Clear (Sample)"
        }
      ],
      queue: [
        { ticketId: "Q-101", vehicle: "Hyundai Kona Electric", driver: "Rohan K.", joinedAt: "10 min ago", isUser: false },
        { ticketId: "Q-102", vehicle: "Mahindra XUV400", driver: "Priya M.", joinedAt: "6 min ago", isUser: false },
        { ticketId: "Q-103", vehicle: "Tata Tiago EV", driver: "Kabir S.", joinedAt: "2 min ago", isUser: false }
      ]
    },
    {
      id: "stn-2",
      name: "EcoVolt Campus Station",
      location: "North Campus Parking Block B",
      distanceKm: 2.1,
      hours: "06:00 AM – 11:00 PM",
      tariff: "₹12 / kWh",
      connectors: ["CCS2 (50 kW)", "Type 2 (22 kW)"],
      mapX: 350,
      mapY: 95,
      arrivalRate: 4.5,
      serviceRate: 2.0,
      bays: [
        { id: 1, name: "Bay 1", status: "Available", powerKw: 50, connector: "CCS2 DC Fast", vehicle: null, estRemainingMin: 0, irSensorState: "Clear (Sample)" },
        { id: 2, name: "Bay 2", status: "Available", powerKw: 50, connector: "CCS2 DC Fast", vehicle: null, estRemainingMin: 0, irSensorState: "Clear (Sample)" },
        { id: 3, name: "Bay 3", status: "Occupied", powerKw: 22, connector: "Type 2 AC", vehicle: "BYD Atto 3", estRemainingMin: 15, irSensorState: "Vehicle Detected (Sample)" },
        { id: 4, name: "Bay 4", status: "Available", powerKw: 22, connector: "Type 2 AC", vehicle: null, estRemainingMin: 0, irSensorState: "Clear (Sample)" }
      ],
      queue: [
        { ticketId: "Q-201", vehicle: "Tata Punch EV", driver: "Neha V.", joinedAt: "4 min ago", isUser: false }
      ]
    },
    {
      id: "stn-3",
      name: "MetroCharge City Plaza",
      location: "Central Metro Gate 3, Ring Road",
      distanceKm: 3.4,
      hours: "24/7 Open",
      tariff: "₹15 / kWh",
      connectors: ["CCS2 (60 kW)", "CHAdeMO (50 kW)"],
      mapX: 410,
      mapY: 235,
      arrivalRate: 7.2,
      serviceRate: 2.0,
      bays: [
        { id: 1, name: "Bay 1", status: "Occupied", powerKw: 60, connector: "CCS2 DC Fast", vehicle: "Kia EV6", estRemainingMin: 12, irSensorState: "Vehicle Detected (Sample)" },
        { id: 2, name: "Bay 2", status: "Occupied", powerKw: 60, connector: "CCS2 DC Fast", vehicle: "Hyundai Ioniq 5", estRemainingMin: 22, irSensorState: "Vehicle Detected (Sample)" },
        { id: 3, name: "Bay 3", status: "Occupied", powerKw: 50, connector: "CHAdeMO", vehicle: "Nissan Leaf", estRemainingMin: 19, irSensorState: "Vehicle Detected (Sample)" },
        { id: 4, name: "Bay 4", status: "Occupied", powerKw: 22, connector: "Type 2 AC", vehicle: "MG Comet EV", estRemainingMin: 8, irSensorState: "Vehicle Detected (Sample)" }
      ],
      queue: [
        { ticketId: "Q-301", vehicle: "Tata Nexon EV Max", driver: "Vikram R.", joinedAt: "14 min ago", isUser: false },
        { ticketId: "Q-302", vehicle: "Citroen eC3", driver: "Ananya D.", joinedAt: "9 min ago", isUser: false },
        { ticketId: "Q-303", vehicle: "MG ZS EV", driver: "Siddharth P.", joinedAt: "5 min ago", isUser: false },
        { ticketId: "Q-304", vehicle: "Tata Tigor EV", driver: "Meera T.", joinedAt: "1 min ago", isUser: false }
      ]
    },
    {
      id: "stn-4",
      name: "SolarBay Greenway",
      location: "East Expressway Service Lane",
      distanceKm: 4.9,
      hours: "24/7 Open",
      tariff: "₹13 / kWh",
      connectors: ["CCS2 (50 kW)", "Type 2 (22 kW)"],
      mapX: 110,
      mapY: 255,
      arrivalRate: 3.0,
      serviceRate: 2.0,
      bays: [
        { id: 1, name: "Bay 1", status: "Available", powerKw: 50, connector: "CCS2 DC Fast", vehicle: null, estRemainingMin: 0, irSensorState: "Clear (Sample)" },
        { id: 2, name: "Bay 2", status: "Occupied", powerKw: 50, connector: "CCS2 DC Fast", vehicle: "Volvo XC40 Recharge", estRemainingMin: 20, irSensorState: "Vehicle Detected (Sample)" },
        { id: 3, name: "Bay 3", status: "Available", powerKw: 22, connector: "Type 2 AC", vehicle: null, estRemainingMin: 0, irSensorState: "Clear (Sample)" },
        { id: 4, name: "Bay 4", status: "Available", powerKw: 22, connector: "Type 2 AC", vehicle: null, estRemainingMin: 0, irSensorState: "Clear (Sample)" }
      ],
      queue: []
    }
  ]
};
