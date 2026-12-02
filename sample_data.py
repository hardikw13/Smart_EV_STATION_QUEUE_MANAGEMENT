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
        "name": "VoltQueue Demo Station 1",
        "location": "Demo Location A (Sample Coordinates)",
        "isDemo": True,
        "mapX": 170,
        "mapY": 135,
        "arrivalRate": 3.0,
        "serviceRate": 2.0,
        "bays": [
            {
                "id": 1,
                "name": "Bay 1",
                "status": "Occupied",
                "sensorState": "Demo: Vehicle detected",
            },
            {
                "id": 2,
                "name": "Bay 2",
                "status": "Available",
                "sensorState": "Demo: Bay clear",
            },
        ],
        "queueCount": 0,
    },
    {
        "id": "stn-2",
        "name": "VoltQueue Demo Station 2",
        "location": "Demo Location B (Sample Coordinates)",
        "isDemo": True,
        "mapX": 355,
        "mapY": 95,
        "arrivalRate": 2.0,
        "serviceRate": 2.0,
        "bays": [
            {
                "id": 1,
                "name": "Bay 1",
                "status": "Occupied",
                "sensorState": "Demo: Vehicle detected",
            },
            {
                "id": 2,
                "name": "Bay 2",
                "status": "Occupied",
                "sensorState": "Demo: Vehicle detected",
            },
        ],
        "queueCount": 0,
    },
    {
        "id": "stn-3",
        "name": "VoltQueue Demo Station 3",
        "location": "Demo Location C (Sample Coordinates)",
        "isDemo": True,
        "mapX": 385,
        "mapY": 235,
        "arrivalRate": 2.6,
        "serviceRate": 2.0,
        "bays": [
            {
                "id": 1,
                "name": "Bay 1",
                "status": "Occupied",
                "sensorState": "Demo: Vehicle detected",
            },
            {
                "id": 2,
                "name": "Bay 2",
                "status": "Occupied",
                "sensorState": "Demo: Vehicle detected",
            },
        ],
        "queueCount": 2,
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
