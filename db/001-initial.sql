CREATE TABLE software (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  summary text NOT NULL,
  description text NOT NULL,
  category text NOT NULL,
  "repositoryUrl" text NOT NULL,
  license text NOT NULL,
  platform text NOT NULL,
  version text NOT NULL,
  "officialUrl" text NOT NULL,
  "baiduUrl" text NOT NULL DEFAULT '',
  sha256 text NOT NULL DEFAULT '',
  published boolean NOT NULL DEFAULT false,
  "clickCount" integer NOT NULL DEFAULT 0 CHECK ("clickCount" >= 0),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX software_published_category ON software (category) WHERE published;
