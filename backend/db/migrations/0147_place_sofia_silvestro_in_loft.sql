-- Sofia Silvestro was added to Crew without the "New hire" box ticked. Gives
-- that profile the LOFT record the box would have created, linked the same way.
WITH member AS (
  SELECT * FROM crew_members
  WHERE id = '5b87b17f-f663-4ebc-946c-fc42eba6bee7' AND trainee_id IS NULL AND archived = false
), trainee AS (
  INSERT INTO trainees (first_name, last_name, type, role, fleet, phase, syllabus_id)
  SELECT first_name, last_name, type, role, fleets[1], 1, syllabus_id FROM member
  RETURNING id
)
UPDATE crew_members SET trainee_id = (SELECT id FROM trainee)
WHERE id IN (SELECT id FROM member);
