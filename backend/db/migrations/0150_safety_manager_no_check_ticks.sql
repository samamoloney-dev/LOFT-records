-- The Safety Manager conducts no checking or training, so holds no check
-- access ticks (which is what would offer them as an assessor).
UPDATE users SET check_access = '{}' WHERE role = 'SAFETY_MANAGER';
