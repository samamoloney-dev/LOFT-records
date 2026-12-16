-- Human Factors Supervisory is for everyone who trains or checks, not only
-- pilot Examiners, Check Captains and Training Captains. It stays limited by
-- staff role, and now reaches cabin attendant training staff too, so it is no
-- longer "Pilots only". Staff without a crew profile have nothing to track it
-- against; their evidence stays on the FS Staff page.
UPDATE competency_types
SET applies_to = NULL,
    staff_roles = ARRAY['EXAMINER', 'CC', 'TRAINING_CAPTAIN', 'SIMULATOR_ONLY',
                        'CA_CHECKER', 'CA_TRAINER', 'CA_MANAGER', 'GROUND_INSTRUCTOR']::user_role[]
WHERE lower(btrim(name)) IN ('human factors supervisory', 'human factor supervisory');
