CREATE TABLE IF NOT EXISTS mirror_cleanup_jobs (
  software_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('baidu', 'pan123', 'xunlei')),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  version text,
  PRIMARY KEY (software_id, provider)
);

CREATE TABLE IF NOT EXISTS mirror_cleanup_checked (
  software_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('baidu', 'pan123', 'xunlei')),
  version text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (software_id, provider)
);

CREATE TABLE IF NOT EXISTS mirror_cleanup_history (
  software_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  provider text NOT NULL,
  version text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (software_id, provider, version)
);
