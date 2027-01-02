CREATE TABLE IF NOT EXISTS software_install_channels (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  software_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  manager text NOT NULL CHECK (manager IN ('winget', 'scoop', 'brew_cask', 'brew_formula', 'docker')),
  package_id text NOT NULL,
  bucket_or_tap text NOT NULL DEFAULT '',
  command text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  verify_status text NOT NULL DEFAULT 'unverified' CHECK (verify_status IN ('verified', 'unverified', 'failed')),
  evidence_url text NOT NULL DEFAULT '',
  verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (software_id, manager)
);

CREATE INDEX IF NOT EXISTS idx_install_channels_manager_verified
  ON software_install_channels (manager, verified)
  WHERE verified = true;
