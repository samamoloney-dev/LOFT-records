-- 0144 kept the old cabin attendant items that someone had ticked (one archived
-- Fokker 100 record had them all), which left them on every trainee's list.
-- They are retired instead: shown only on a record that has ticks against them.
ALTER TABLE syllabus_items ADD COLUMN retired BOOLEAN NOT NULL DEFAULT false;
UPDATE syllabus_items SET retired = true
 WHERE fleet IN ('CA_DASH_8', 'CA_FOKKER_100') AND syllabus_id IS NULL AND sort_order IS NULL;
