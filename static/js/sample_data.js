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
      name: "VoltQueue ESP32 Station 1",
      location: "Prototype Model Station (ESP32 Sensor Node)",
      isDemo: true,
      isModelStation: true,
      deviceType: "ESP32",
      lat: 28.6139,
      lng: 77.2090,
      mapX: 270,
      mapY: 155,
      arrivalRate: 3.0,
      serviceRate: 2.0,
      bays: [
        {
          id: 1,
          name: "Bay 1",
          status: "Occupied",
          sensorState: "Demo: Vehicle detected (Awaiting ESP32)"
        },
        {
          id: 2,
          name: "Bay 2",
          status: "Available",
          sensorState: "Demo: Bay clear (Awaiting ESP32)"
        }
      ],
      queueCount: 0
    }
  ]
};
