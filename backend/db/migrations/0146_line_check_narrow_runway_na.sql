-- Pilot Line Check (SA_490): the narrow runway supplement can be marked N/A.
-- A change to the form, so it moves to revision 26/02.
UPDATE check_form_items SET kind = 'tick_na'
WHERE form_key = 'PILOT_LINE_CHECK' AND kind = 'tick' AND description ILIKE 'Narrow runway supplement%';

UPDATE form_reference_docs SET revision = '26/02'
WHERE form_key = 'PILOT_LINE_CHECK' AND revision = '26/01';
