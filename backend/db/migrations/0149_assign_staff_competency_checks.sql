-- HOTC, HOFO and Flight Ops Admin can give a Personnel (Air) Competency Check
-- to the person who is to conduct it (the Ground Instructor Check already had
-- these columns).
ALTER TABLE personnel_competency_checks
  ADD COLUMN assigned_to      UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN assigned_to_name TEXT,
  ADD COLUMN assigned_to_arn  TEXT,
  ADD COLUMN assigned_to_role TEXT;
