-- Dangerous Goods runs two years from completion and then to the end of that
-- month. A course can now be flagged to expire at the end of the month its
-- period lands in.
--
-- DAMP (Drug & Alcohol) lasts 30 months every time; there is no different
-- first period.
--
-- Nothing already saved against anyone changes.
ALTER TABLE competency_types ADD COLUMN expires_end_of_month BOOLEAN NOT NULL DEFAULT false;

UPDATE competency_types SET expires_end_of_month = true
WHERE lower(btrim(name)) IN ('dangerous goods awareness', 'dangerous goods');

UPDATE competency_types
SET first_valid_number = NULL, first_valid_unit = NULL, valid_number = 30, valid_unit = 'MONTHS'
WHERE lower(btrim(name)) IN ('drug & alcohol training', 'damp');
