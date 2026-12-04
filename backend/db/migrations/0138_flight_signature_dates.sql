-- LOFT flight signatures are now made with a signing PIN, so record when each
-- was signed. Names already typed on earlier flights stay as they are, undated.
ALTER TABLE flights ADD COLUMN assessor_signature_at TIMESTAMPTZ;
ALTER TABLE flights ADD COLUMN candidate_signature_at TIMESTAMPTZ;
