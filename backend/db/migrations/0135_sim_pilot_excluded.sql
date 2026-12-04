-- Pilots the Training Coordinator leaves alone, e.g. an external check captain
-- who arranges their own IPC/PC. Affects the coordinator only.
ALTER TABLE sim_pilot_settings ADD COLUMN excluded BOOLEAN NOT NULL DEFAULT false;
