-- Both direct and remote metadata sync bind existing software before any board run.
-- Create only the missing parent, never replace review, ban or publication history.
CREATE FUNCTION bind_observed_repository() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  repo_path text;
BEGIN
  repo_path := substring(NEW."repositoryUrl" FROM
    '(?i)^https://github[.]com/([a-z0-9-]+/[a-z0-9_.-]+?)(?:[.]git)?/?$');
  IF repo_path IS NOT NULL THEN
    INSERT INTO github_repositories (repo_id, full_name, verified_at)
    VALUES (NEW.github_repo_id, repo_path, NEW.repo_checked_at)
    ON CONFLICT (repo_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_software_bind_observed_repository
  BEFORE UPDATE OF github_repo_id ON software
  FOR EACH ROW WHEN (OLD.github_repo_id IS NULL AND NEW.github_repo_id IS NOT NULL
    AND NEW.repo_checked_at IS NOT NULL)
  EXECUTE FUNCTION bind_observed_repository();
