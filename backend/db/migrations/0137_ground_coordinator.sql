-- Ground courses in the Training Coordinator (see lib/groundPlanner.js).
-- sim_pilot_settings now holds the coordinator's settings for any crew member:
-- last_day applies to sim and ground alike; ground_excluded leaves someone out
-- of ground courses only (excluded stays sim only); ep_fleet is the EP session
-- a cabin attendant on both types attends.
ALTER TABLE sim_pilot_settings ADD COLUMN ground_excluded BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE sim_pilot_settings ADD COLUMN ep_fleet TEXT;

-- Accepted ground sessions. people: [{ crewMemberId, filled }].
CREATE TABLE ground_sessions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course           TEXT NOT NULL,
  audience         TEXT NOT NULL,
  day              DATE NOT NULL,
  people           JSONB NOT NULL,
  accepted_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  accepted_by_name TEXT,
  accepted_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
