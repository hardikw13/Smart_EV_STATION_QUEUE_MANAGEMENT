"""
sample_data.py
---------------------------------------------------------
Clearly labelled DEMO DATA for the VoltQueue Flask backend.
Used until Firebase + NodeMCU sensor feeds are configured.
All stations reflect the 2-bay prototype (Bay 1 and Bay 2)
with sensor-detected queue counts (no fake tickets, prices,
hours, or invented real-world station locations).
"""

from copy import deepcopy


INITIAL_STATIONS = [
    {
        "id": "stn-1",
        "name": "VoltQueue ESP32 Station 1",
        "location": "Prototype Model Station (ESP32 Sensor Node)",
        "isDemo": True,
        "isModelStation": True,
        "deviceType": "ESP32",
        "lat": 28.6139,
        "lng": 77.2090,
        "mapX": 270,
        "mapY": 155,
        "arrivalRate": 3.0,
        "serviceRate": 2.0,
        "bays": [
            {
                "id": 1,
                "name": "Bay 1",
                "status": "Occupied",
                "sensorState": "Demo: Vehicle detected (Awaiting ESP32)",
            },
            {
                "id": 2,
                "name": "Bay 2",
                "status": "Available",
                "sensorState": "Demo: Bay clear (Awaiting ESP32)",
            },
        ],
        "queueCount": 0,
    },
]

DEMO_USERS = {
    "aarav@evuser.com": {
        "name": "Aarav Verma",
        "email": "aarav@evuser.com",
        "password": "ev123456",  # Demo only! Never store plaintext passwords in production.
        "vehicle": "EV Hatchback",
        "connector": "CCS2 (DC Fast)",
    }
}


def get_initial_stations():
    return deepcopy(INITIAL_STATIONS)


def get_initial_users():
    return deepcopy(DEMO_USERS)
