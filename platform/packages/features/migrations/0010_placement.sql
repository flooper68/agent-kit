ALTER TABLE controllers ADD COLUMN capabilities TEXT NOT NULL DEFAULT '[]';
ALTER TABLE controllers ADD COLUMN platform TEXT;
ALTER TABLE controllers ADD COLUMN last_check INTEGER;
