-- A pilot who is leaving: the Training Coordinator plans only what falls due by
-- their last day. Affects the coordinator only.
ALTER TABLE sim_pilot_settings ADD COLUMN last_day DATE;
