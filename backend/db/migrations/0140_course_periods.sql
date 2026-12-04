-- How long each course lasts: a course expires on its completion date plus
-- this period (no early-renewal or month-end rules). A course with no period
-- has its expiry typed by hand (Medical and ASIC, whose expiry is printed on
-- the document). first_valid_* is only for a course whose first completion
-- lasts a different time (Drug & Alcohol: 24 months, then 30).
--
-- Human Factors 1-3 and Refresher Training have their own rules (see
-- lib/humanFactors.js and lib/coursePeriods.js) and take no period here.
--
-- Nothing already saved against anyone changes.
ALTER TABLE competency_types
  ADD COLUMN valid_number INTEGER CHECK (valid_number BETWEEN 1 AND 3650),
  ADD COLUMN valid_unit TEXT CHECK (valid_unit IN ('DAYS', 'MONTHS', 'YEARS')),
  ADD COLUMN first_valid_number INTEGER CHECK (first_valid_number BETWEEN 1 AND 3650),
  ADD COLUMN first_valid_unit TEXT CHECK (first_valid_unit IN ('DAYS', 'MONTHS', 'YEARS')),
  ADD CONSTRAINT competency_types_valid_pair CHECK ((valid_number IS NULL) = (valid_unit IS NULL)),
  ADD CONSTRAINT competency_types_first_valid_pair CHECK (
    (first_valid_number IS NULL) = (first_valid_unit IS NULL)
    AND (first_valid_number IS NULL OR valid_number IS NOT NULL)
  );

-- The operator's own periods. Each course is matched by name, ignoring case
-- and surrounding spaces; both wordings are listed where they have differed.
UPDATE competency_types SET valid_number = 1, valid_unit = 'YEARS'
WHERE lower(btrim(name)) IN (
  'fs pilot recurrent training', 'flight standards pilot recurrent training',
  'upset prevention and recovery training', 'uprt',
  'cpr refresher', 'cpr training'
);

UPDATE competency_types SET valid_number = 2, valid_unit = 'YEARS'
WHERE lower(btrim(name)) IN (
  'dangerous goods awareness', 'dangerous goods',
  'efb administrator training', 'efb training',
  'examiner proficiency check',
  'human factors supervisory', 'human factor supervisory',
  'maintenance authority & part 42 training dash 8',
  'maintenance authority & part 42 training f100',
  'maintenance authority & part 42 training metro',
  'sms recurrent training', 'sms training',
  'skippers aviation fatigue management', 'fatigue management',
  'cfit',
  'professional development program - fer'
);

UPDATE competency_types SET valid_number = 3, valid_unit = 'YEARS'
WHERE lower(btrim(name)) IN ('provide first aid', 'first aid');

UPDATE competency_types
SET first_valid_number = 24, first_valid_unit = 'MONTHS', valid_number = 30, valid_unit = 'MONTHS'
WHERE lower(btrim(name)) IN ('drug & alcohol training', 'damp');
