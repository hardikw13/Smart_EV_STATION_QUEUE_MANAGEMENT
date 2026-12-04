-- Optional SQL Schema Reference for VoltQueue (2 Charging Bays)
-- Note: Planned live sensor flow uses NodeMCU -> Firebase -> Web App.

CREATE TABLE IF NOT EXISTS stations (
    station_id VARCHAR(32) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    location VARCHAR(255) NOT NULL,
    arrival_rate DOUBLE PRECISION DEFAULT 3.0,
    service_rate DOUBLE PRECISION DEFAULT 2.0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS charging_bays (
    id SERIAL PRIMARY KEY,
    station_id VARCHAR(32) NOT NULL REFERENCES stations(station_id) ON DELETE CASCADE,
    bay_number INTEGER NOT NULL CHECK (bay_number BETWEEN 1 AND 2),
    status VARCHAR(20) NOT NULL CHECK (status IN ('Available', 'Occupied')),
    ir_sensor_state VARCHAR(64) DEFAULT 'Clear',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (station_id, bay_number)
);

-- Stores raw events sent from NodeMCU + IR sensors
CREATE TABLE IF NOT EXISTS sensor_logs (
    log_id SERIAL PRIMARY KEY,
    station_id VARCHAR(32) NOT NULL REFERENCES stations(station_id) ON DELETE CASCADE,
    bay_number INTEGER NOT NULL CHECK (bay_number BETWEEN 1 AND 2),
    device_id VARCHAR(64) DEFAULT 'nodemcu-01',
    ir_detected BOOLEAN NOT NULL,
    event_type VARCHAR(24) NOT NULL CHECK (event_type IN ('entry', 'exit')),
    recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Stores user accounts for the driver-facing web app
CREATE TABLE IF NOT EXISTS users (
    user_id SERIAL PRIMARY KEY,
    full_name VARCHAR(120) NOT NULL,
    email VARCHAR(160) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    ev_model VARCHAR(100) DEFAULT 'EV Vehicle',
    preferred_connector VARCHAR(64) DEFAULT 'CCS2 (DC Fast)',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Stores EV car models from the car catalog dataset
CREATE TABLE IF NOT EXISTS car_models (
    car_id INTEGER PRIMARY KEY,
    make VARCHAR(100) NOT NULL,
    model VARCHAR(150) NOT NULL,
    variant VARCHAR(150),
    battery_capacity_kwh DOUBLE PRECISION,
    energy_consumption_kwh_per_km DOUBLE PRECISION,
    real_world_range_km DOUBLE PRECISION
);

CREATE INDEX IF NOT EXISTS idx_car_models_search
ON car_models (make, model);
