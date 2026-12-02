/**
 * sample_data.js
 * ---------------------------------------------------------
 * Clearly labelled DEMO DATA for the VoltQueue frontend.
 * Used until Firebase and NodeMCU sensors are configured.
 *
 * Prototype configuration:
 *   - 2 charging bays per station (Bay 1 and Bay 2)
 *   - Sensor-detected queue count (integer only; no fake tickets)
 *   - Demo station names & coordinates (not real station locations)
 */

window.SAMPLE_DATA = {
  meta: {
    dataSource: "demo",
    isDemo: true,
    firebaseConfigured: false,
    iotConnected: false,
    lastUpdated: "Demo Snapshot"
  },

  stations: [
    {
      id: "stn-1",
      name: "VoltQueue Demo Station 1",
      location: "Demo Location A (Sample Coordinates)",
      isDemo: true,
      mapX: 170,
      mapY: 135,
      arrivalRate: 3.0,
      serviceRate: 2.0,
      bays: [
        {
          id: 1,
          name: "Bay 1",
          status: "Occupied",
          sensorState: "Demo: Vehicle detected"
        },
        {
          id: 2,
          name: "Bay 2",
          status: "Available",
          sensorState: "Demo: Bay clear"
        }
      ],
      queueCount: 0
    },
    {
      id: "stn-2",
      name: "VoltQueue Demo Station 2",
      location: "Demo Location B (Sample Coordinates)",
      isDemo: true,
      mapX: 355,
      mapY: 95,
      arrivalRate: 2.0,
      serviceRate: 2.0,
      bays: [
        {
          id: 1,
          name: "Bay 1",
          status: "Occupied",
          sensorState: "Demo: Vehicle detected"
        },
        {
          id: 2,
          name: "Bay 2",
          status: "Occupied",
          sensorState: "Demo: Vehicle detected"
        }
      ],
      queueCount: 0
    },
    {
      id: "stn-3",
      name: "VoltQueue Demo Station 3",
      location: "Demo Location C (Sample Coordinates)",
      isDemo: true,
      mapX: 385,
      mapY: 235,
      arrivalRate: 2.6,
      serviceRate: 2.0,
      bays: [
        {
          id: 1,
          name: "Bay 1",
          status: "Occupied",
          sensorState: "Demo: Vehicle detected"
        },
        {
          id: 2,
          name: "Bay 2",
          status: "Occupied",
          sensorState: "Demo: Vehicle detected"
        }
      ],
      queueCount: 2
    }
  ]
};
