CREATE TABLE IF NOT EXISTS alternative_reviews (
  source_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  target_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  frozen_rank integer,
  lease uuid,
  due_at timestamptz NOT NULL DEFAULT now(),
  decision text CHECK (decision IN ('same','partial','different','unknown')),
  task text,
  reviewed_at timestamptz,
  PRIMARY KEY (source_id, target_id),
  CHECK (source_id <> target_id)
);
CREATE INDEX IF NOT EXISTS alternative_reviews_target ON alternative_reviews(target_id);
CREATE INDEX IF NOT EXISTS alternative_pending ON alternative_reviews(due_at) WHERE decision IS NULL;

CREATE OR REPLACE FUNCTION invalidate_alternative_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM alternative_reviews WHERE source_id = NEW.id OR target_id = NEW.id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS invalidate_alternatives ON software;
CREATE TRIGGER invalidate_alternatives AFTER UPDATE ON software FOR EACH ROW
WHEN ((OLD.github_repo_id, OLD.name, OLD.summary, OLD.description, OLD.platform, OLD.supported_os)
  IS DISTINCT FROM (NEW.github_repo_id, NEW.name, NEW.summary, NEW.description, NEW.platform, NEW.supported_os))
EXECUTE FUNCTION invalidate_alternative_review();
