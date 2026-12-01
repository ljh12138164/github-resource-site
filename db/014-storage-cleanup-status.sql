CREATE TABLE IF NOT EXISTS r2_media_cleanup_status (
  bucket_id text PRIMARY KEY,
  last_run_at timestamptz NOT NULL,
  last_run jsonb NOT NULL
);
