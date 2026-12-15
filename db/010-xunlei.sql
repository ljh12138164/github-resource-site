ALTER TABLE software
  ADD COLUMN IF NOT EXISTS "xunleiUrl" text NOT NULL DEFAULT '';

ALTER TABLE software_packages
  ADD COLUMN IF NOT EXISTS "xunleiUrl" text NOT NULL DEFAULT '';
