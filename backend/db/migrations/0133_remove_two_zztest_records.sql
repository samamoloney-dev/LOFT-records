-- Removes two leftover test records, both named "ZZTest MedicalCheck", created
-- and archived within minutes on 27/08/2026 while the medical certificate
-- feature was being tried out. Approved by the HOTC on 27/11/2026.
--
-- This deliberately goes round the app's rule that an archived crew record is
-- kept for 4 years: that rule is for real people. It is limited to these two
-- records by their exact ids AND only while each is still an archived record of
-- that name, not linked to a staff account and with no check on file - so it can
-- match nothing else, and does nothing in any other copy of the system. Their
-- attached rows (the test medical certificate copy) go with them. Each removal
-- is noted in the audit log.
WITH removed AS (
  DELETE FROM crew_members c
  WHERE c.id IN ('70a203ed-ea51-4300-8e8a-1cd5e38044ea', 'b1dc6385-2921-4c7c-b3d8-db13dfb0b1ac')
    AND lower(c.first_name || ' ' || c.last_name) = 'zztest medicalcheck'
    AND c.archived = true
    AND c.user_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM checks k WHERE k.crew_member_id = c.id)
  RETURNING c.id
)
INSERT INTO audit_log (user_id, action, target_table, target_id)
SELECT NULL, 'DELETE_TEST_RECORD', 'crew_members', id FROM removed;
