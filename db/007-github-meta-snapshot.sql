ALTER TABLE software
  ADD COLUMN IF NOT EXISTS "stars" integer NOT NULL DEFAULT 0 CHECK ("stars" >= 0),
  ADD COLUMN IF NOT EXISTS "pushedAt" timestamptz,
  ADD COLUMN IF NOT EXISTS "previewImageUrl" text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS software_published_stars ON software ("stars" DESC, id ASC) WHERE published;
