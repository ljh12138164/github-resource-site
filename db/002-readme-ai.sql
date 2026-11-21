ALTER TABLE software
  ADD COLUMN IF NOT EXISTS readme text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "aiSummary" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "readmeUpdatedAt" timestamptz,
  ADD COLUMN IF NOT EXISTS "aiSummaryUpdatedAt" timestamptz,
  ADD COLUMN IF NOT EXISTS "aiSummaryModel" text NOT NULL DEFAULT '';
