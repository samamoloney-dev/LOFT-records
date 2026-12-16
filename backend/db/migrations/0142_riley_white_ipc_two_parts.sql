-- Riley White's Metro IPC was recorded before IPCs had two parts: one form dated
-- 07/03/2026, the date of the second (RNP) part. The first (simulator) part was
-- on 12/02/2026. Record it as the two-part IPC it was, so the proficiency check
-- clock and the 8-month limit count from 12/02/2026 and the IPC from 07/03/2026.
-- Matched by the form's id; nothing happens anywhere it does not exist.
UPDATE checks
SET details = details || jsonb_build_object(
  'part1Result', 'PASS',
  'part1Date', '2026-02-12',
  'rnp', jsonb_build_object(
    'date', '2026-03-07',
    'result', 'PASS',
    'comments', 'Recorded from the earlier single form: simulator part on 12/02/2026, RNP part on 07/03/2026.'
  )
)
WHERE id = '48b27b45-55f9-40b1-8b19-09a8f78e3a39'
  AND check_type = 'RECURRENT_SIMULATOR'
  AND details->>'variant' = 'IPC_PC'
  AND NOT (details ? 'part1Date');
