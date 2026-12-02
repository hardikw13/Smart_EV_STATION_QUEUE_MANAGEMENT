-- PostgreSQL Database Schema for EV Smart Charging Queue Management System
-- Run this after creating your database, e.g.:
--   createdb ev_charging_db
--   psql -d ev_charging_db -f database/schema.sql

CREATE TABLE IF NOT EXISTS stations (
    station_id VARCHAR(32) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    location VARCHAR(255) NOT NULL,
    hours VARCHAR(64) DEFAULT '24/7 Open',
    tariff VARCHAR(32) DEFAULT '₹14 / kWh',
    arrival_rate DOUBLE PRECISION DEFAULT 6.0,
    service_rate DOUBLE PRECISION DEFAULT 2.0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS charging_bays (
    id SERIAL PRIMARY KEY,
    station_id VARCHAR(32) NOT NULL REFERENCES stations(station_id) ON DELETE CASCADE,
    bay_number INTEGER NOT NULL CHECK (bay_number BETWEEN 1 AND 4),
    status VARCHAR(20) NOT NULL CHECK (status IN ('Available', 'Occupied')),
    power_kw INTEGER NOT NULL DEFAULT 50,
    connector VARCHAR(64) NOT NULL DEFAULT 'CCS2 DC Fast',
    vehicle_label VARCHAR(80),
    ir_sensor_state VARCHAR(64) DEFAULT 'Clear',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (station_id, bay_number)
);

-- Stores raw events sent from NodeMCU + IR sensors
CREATE TABLE IF NOT EXISTS sensor_logs (
    log_id SERIAL PRIMARY KEY,
    station_id VARCHAR(32) NOT NULL REFERENCES stations(station_id) ON DELETE CASCADE,
    bay_number INTEGER NOT NULL CHECK (bay_number BETWEEN 1 AND 4),
    device_id VARCHAR(64) DEFAULT 'nodemcu-01',
    ir_detected BOOLEAN NOT NULL,
    event_type VARCHAR(24) NOT NULL CHECK (event_type IN ('entry', 'exit')),
    recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Stores M/M/4 queueing-model calculation snapshots
CREATE TABLE IF NOT EXISTS queue_snapshots (
    snapshot_id SERIAL PRIMARY KEY,
    station_id VARCHAR(32) NOT NULL REFERENCES stations(station_id) ON DELETE CASCADE,
    vehicles_waiting INTEGER NOT NULL DEFAULT 0,
    arrival_rate DOUBLE PRECISION NOT NULL,
    service_rate DOUBLE PRECISION NOT NULL,
    utilization DOUBLE PRECISION NOT NULL,
    prob_wait_pct INTEGER NOT NULL,
    expected_queue_length DOUBLE PRECISION NOT NULL,
    est_wait_minutes INTEGER NOT NULL,
    calculated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Stores user accounts for the driver-facing web app
CREATE TABLE IF NOT EXISTS users (
    user_id SERIAL PRIMARY KEY,
    full_name VARCHAR(120) NOT NULL,
    email VARCHAR(160) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    ev_model VARCHAR(100) DEFAULT 'Tata Nexon EV',
    preferred_connector VARCHAR(64) DEFAULT 'CCS2 (DC Fast)',
    battery_kwh INTEGER DEFAULT 40,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
