"""
sample_data.py
---------------------------------------------------------
Clearly separated SAMPLE DATA for the Flask backend.
Used when PostgreSQL is not configured and NodeMCU IR sensors
have not sent live updates yet.
"""

from copy import deepcopy


INITIAL_STATIONS = [
    {
        "id": "stn-1",
        "name": "GreenGrid EV Hub — Sector 14",
        "location": "Plot 12, Sector 14 Tech Park, Main Boulevard",
        "distanceKm": 0.8,
        "hours": "24/7 Open",
        "tariff": "₹14 / kWh",
        "connectors": ["CCS2 (50 kW)", "Type 2 (22 kW)"],
        "mapX": 165,
        "mapY": 145,
        "arrivalRate": 6.0,
        "serviceRate": 2.0,
        "bays": [
            {
                "id": 1,
                "name": "Bay 1",
                "status": "Occupied",
                "powerKw": 50,
                "connector": "CCS2 DC Fast",
                "vehicle": "Tata Nexon EV",
                "estRemainingMin": 18,
                "irSensorState": "Vehicle Detected (Sample)",
            },
            {
                "id": 2,
                "name": "Bay 2",
                "status": "Available",
                "powerKw": 50,
                "connector": "CCS2 DC Fast",
                "vehicle": None,
                "estRemainingMin": 0,
                "irSensorState": "Clear (Sample)",
            },
            {
                "id": 3,
                "name": "Bay 3",
                "status": "Occupied",
                "powerKw": 22,
                "connector": "Type 2 AC",
                "vehicle": "MG ZS EV",
                "estRemainingMin": 26,
                "irSensorState": "Vehicle Detected (Sample)",
            },
            {
                "id": 4,
                "name": "Bay 4",
                "status": "Available",
                "powerKw": 22,
                "connector": "Type 2 AC",
                "vehicle": None,
                "estRemainingMin": 0,
                "irSensorState": "Clear (Sample)",
            },
        ],
        "queue": [
            {"ticketId": "Q-101", "vehicle": "Hyundai Kona Electric", "driver": "Rohan K.", "joinedAt": "10 min ago", "isUser": False},
            {"ticketId": "Q-102", "vehicle": "Mahindra XUV400", "driver": "Priya M.", "joinedAt": "6 min ago", "isUser": False},
            {"ticketId": "Q-103", "vehicle": "Tata Tiago EV", "driver": "Kabir S.", "joinedAt": "2 min ago", "isUser": False},
        ],
    },
    {
        "id": "stn-2",
        "name": "EcoVolt Campus Station",
        "location": "North Campus Parking Block B",
        "distanceKm": 2.1,
        "hours": "06:00 AM – 11:00 PM",
        "tariff": "₹12 / kWh",
        "connectors": ["CCS2 (50 kW)", "Type 2 (22 kW)"],
        "mapX": 350,
        "mapY": 95,
        "arrivalRate": 4.5,
        "serviceRate": 2.0,
        "bays": [
            {"id": 1, "name": "Bay 1", "status": "Available", "powerKw": 50, "connector": "CCS2 DC Fast", "vehicle": None, "estRemainingMin": 0, "irSensorState": "Clear (Sample)"},
            {"id": 2, "name": "Bay 2", "status": "Available", "powerKw": 50, "connector": "CCS2 DC Fast", "vehicle": None, "estRemainingMin": 0, "irSensorState": "Clear (Sample)"},
            {"id": 3, "name": "Bay 3", "status": "Occupied", "powerKw": 22, "connector": "Type 2 AC", "vehicle": "BYD Atto 3", "estRemainingMin": 15, "irSensorState": "Vehicle Detected (Sample)"},
            {"id": 4, "name": "Bay 4", "status": "Available", "powerKw": 22, "connector": "Type 2 AC", "vehicle": None, "estRemainingMin": 0, "irSensorState": "Clear (Sample)"},
        ],
        "queue": [
            {"ticketId": "Q-201", "vehicle": "Tata Punch EV", "driver": "Neha V.", "joinedAt": "4 min ago", "isUser": False},
        ],
    },
    {
        "id": "stn-3",
        "name": "MetroCharge City Plaza",
        "location": "Central Metro Gate 3, Ring Road",
        "distanceKm": 3.4,
        "hours": "24/7 Open",
        "tariff": "₹15 / kWh",
        "connectors": ["CCS2 (60 kW)", "CHAdeMO (50 kW)"],
        "mapX": 410,
        "mapY": 235,
        "arrivalRate": 7.2,
        "serviceRate": 2.0,
        "bays": [
            {"id": 1, "name": "Bay 1", "status": "Occupied", "powerKw": 60, "connector": "CCS2 DC Fast", "vehicle": "Kia EV6", "estRemainingMin": 12, "irSensorState": "Vehicle Detected (Sample)"},
            {"id": 2, "name": "Bay 2", "status": "Occupied", "powerKw": 60, "connector": "CCS2 DC Fast", "vehicle": "Hyundai Ioniq 5", "estRemainingMin": 22, "irSensorState": "Vehicle Detected (Sample)"},
            {"id": 3, "name": "Bay 3", "status": "Occupied", "powerKw": 50, "connector": "CHAdeMO", "vehicle": "Nissan Leaf", "estRemainingMin": 19, "irSensorState": "Vehicle Detected (Sample)"},
            {"id": 4, "name": "Bay 4", "status": "Occupied", "powerKw": 22, "connector": "Type 2 AC", "vehicle": "MG Comet EV", "estRemainingMin": 8, "irSensorState": "Vehicle Detected (Sample)"},
        ],
        "queue": [
            {"ticketId": "Q-301", "vehicle": "Tata Nexon EV Max", "driver": "Vikram R.", "joinedAt": "14 min ago", "isUser": False},
            {"ticketId": "Q-302", "vehicle": "Citroen eC3", "driver": "Ananya D.", "joinedAt": "9 min ago", "isUser": False},
            {"ticketId": "Q-303", "vehicle": "MG ZS EV", "driver": "Siddharth P.", "joinedAt": "5 min ago", "isUser": False},
            {"ticketId": "Q-304", "vehicle": "Tata Tigor EV", "driver": "Meera T.", "joinedAt": "1 min ago", "isUser": False},
        ],
    },
    {
        "id": "stn-4",
        "name": "SolarBay Greenway",
        "location": "East Expressway Service Lane",
        "distanceKm": 4.9,
        "hours": "24/7 Open",
        "tariff": "₹13 / kWh",
        "connectors": ["CCS2 (50 kW)", "Type 2 (22 kW)"],
        "mapX": 110,
        "mapY": 255,
        "arrivalRate": 3.0,
        "serviceRate": 2.0,
        "bays": [
            {"id": 1, "name": "Bay 1", "status": "Available", "powerKw": 50, "connector": "CCS2 DC Fast", "vehicle": None, "estRemainingMin": 0, "irSensorState": "Clear (Sample)"},
            {"id": 2, "name": "Bay 2", "status": "Occupied", "powerKw": 50, "connector": "CCS2 DC Fast", "vehicle": "Volvo XC40 Recharge", "estRemainingMin": 20, "irSensorState": "Vehicle Detected (Sample)"},
            {"id": 3, "name": "Bay 3", "status": "Available", "powerKw": 22, "connector": "Type 2 AC", "vehicle": None, "estRemainingMin": 0, "irSensorState": "Clear (Sample)"},
            {"id": 4, "name": "Bay 4", "status": "Available", "powerKw": 22, "connector": "Type 2 AC", "vehicle": None, "estRemainingMin": 0, "irSensorState": "Clear (Sample)"},
        ],
        "queue": [],
    },
]

DEMO_USERS = {
    "aarav@evuser.com": {
        "name": "Aarav Verma",
        "email": "aarav@evuser.com",
        "password": "ev123456",  # Demo only! Never store plaintext passwords in production.
        "vehicle": "Tata Nexon EV",
        "connector": "CCS2 (DC Fast)",
        "batteryKwh": 40,
    }
}


def get_initial_stations():
    return deepcopy(INITIAL_STATIONS)


def get_initial_users():
    return deepcopy(DEMO_USERS)
