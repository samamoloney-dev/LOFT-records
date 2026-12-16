-- A signed-off Pilot Line Check keeps the SA_490 revision it was done on.
-- 26/02 took effect on 16 Dec 2026 (narrow runway N/A), so anything dated
-- before that was on 26/01, including older paper checks entered later.
ALTER TABLE checks ADD COLUMN form_revision TEXT;

CREATE FUNCTION stamp_line_check_revision() RETURNS trigger AS $$
BEGIN
  IF NEW.check_type = 'PILOT_LINE_CHECK' AND NEW.completed_at IS NOT NULL AND NEW.form_revision IS NULL THEN
    IF (NEW.completed_at AT TIME ZONE 'Australia/Perth')::date < DATE '2026-12-16' THEN
      NEW.form_revision := '26/01';
    ELSE
      NEW.form_revision := (SELECT revision FROM form_reference_docs WHERE form_key = 'PILOT_LINE_CHECK');
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER checks_stamp_line_check_revision
  BEFORE INSERT OR UPDATE ON checks
  FOR EACH ROW EXECUTE FUNCTION stamp_line_check_revision();

-- Stamps the checks already signed off (the trigger does the work).
UPDATE checks SET form_revision = NULL
WHERE check_type = 'PILOT_LINE_CHECK' AND completed_at IS NOT NULL;
