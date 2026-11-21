CREATE TABLE IF NOT EXISTS software_packages (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "softwareId" integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  version text NOT NULL,
  os text NOT NULL,
  arch text NOT NULL DEFAULT '',
  format text NOT NULL DEFAULT '',
  "fileName" text NOT NULL,
  "sizeLabel" text NOT NULL DEFAULT '',
  "officialUrl" text NOT NULL,
  "baiduUrl" text NOT NULL DEFAULT '',
  sha256 text NOT NULL DEFAULT '',
  "clickCount" integer NOT NULL DEFAULT 0 CHECK ("clickCount" >= 0),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("softwareId", "fileName")
);

CREATE INDEX IF NOT EXISTS software_packages_software_id ON software_packages ("softwareId");
