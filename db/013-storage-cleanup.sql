ALTER TABLE software ADD COLUMN IF NOT EXISTS "mirrorFolders" jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS retired_mirror_folders (
  software_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('baidu', 'pan123', 'xunlei')),
  path text NOT NULL,
  version text NOT NULL,
  retired_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, path)
);

CREATE TABLE IF NOT EXISTS r2_media_cleanup_candidates (
  bucket_id text NOT NULL,
  object_key text NOT NULL,
  object_modified_at timestamptz NOT NULL,
  first_unreferenced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bucket_id, object_key)
);

CREATE OR REPLACE FUNCTION retain_referenced_r2_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM r2_media_cleanup_candidates
  WHERE strpos(concat_ws(E'\n', NEW."previewImageUrl", NEW."avatarUrl", NEW.readme,
                         NEW.description, NEW."aiSummary"), object_key) > 0;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS retain_referenced_r2_media ON software;
CREATE TRIGGER retain_referenced_r2_media
  AFTER INSERT OR UPDATE OF "previewImageUrl", "avatarUrl", readme, description, "aiSummary" ON software
  FOR EACH ROW EXECUTE FUNCTION retain_referenced_r2_media();
