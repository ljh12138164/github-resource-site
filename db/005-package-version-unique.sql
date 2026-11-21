ALTER TABLE software_packages
  DROP CONSTRAINT IF EXISTS "software_packages_softwareId_fileName_key";

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'software_packages_softwareId_version_fileName_key'
  ) THEN
    ALTER TABLE software_packages
      ADD CONSTRAINT "software_packages_softwareId_version_fileName_key"
      UNIQUE ("softwareId", "version", "fileName");
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS software_packages_software_id_version_idx
  ON software_packages ("softwareId", "version");
