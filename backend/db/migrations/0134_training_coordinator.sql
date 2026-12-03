-- Training Coordinator (suggested simulator dates, see lib/simPlanner.js).
-- Both tables belong to the coordinator alone: nothing here changes a crew
-- profile, its dates or its planned dates.

-- What an administrator has entered for a pilot: the IPC "valid to" month (and
-- the IPC it was entered against), whether they can sit in either seat, and for
-- a pilot still in training the earliest date they can go.
CREATE TABLE sim_pilot_settings (
  crew_member_id UUID PRIMARY KEY REFERENCES crew_members(id) ON DELETE CASCADE,
  ipc_valid_to   DATE,
  ipc_basis_date DATE,
  either_seat    BOOLEAN,
  ready_from     DATE,
  updated_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Suggested visits that have been accepted. pilots: [{ crewMemberId, kind }].
CREATE TABLE sim_visits (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fleet            fleet NOT NULL,
  day1             DATE NOT NULL,
  day2             DATE NOT NULL,
  pilots           JSONB NOT NULL,
  accepted_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  accepted_by_name TEXT,
  accepted_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
