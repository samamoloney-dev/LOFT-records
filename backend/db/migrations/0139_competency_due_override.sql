-- When an expiry date the app calculated is changed at the confirmation step,
-- keep what was calculated and why it was changed. Both are cleared if the
-- expiry date is later edited by hand.
ALTER TABLE crew_competencies ADD COLUMN calculated_due_date DATE;
ALTER TABLE crew_competencies ADD COLUMN due_override_reason TEXT;
