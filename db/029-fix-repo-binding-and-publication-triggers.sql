-- Fix repository binding trigger on INSERT/UPDATE, fix publication sync trigger firing when
-- BEFORE UPDATE mutates first_published_at, and reset publication history when re-binding repos.

-- 1. Auto-create missing github_repositories parent row on both INSERT and UPDATE of github_repo_id.
CREATE OR REPLACE FUNCTION bind_observed_repository() RETURNS trigger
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

DROP TRIGGER IF EXISTS trg_software_bind_observed_repository ON software;
CREATE TRIGGER trg_software_bind_observed_repository
  BEFORE INSERT OR UPDATE OF github_repo_id ON software
  FOR EACH ROW WHEN (NEW.github_repo_id IS NOT NULL)
  EXECUTE FUNCTION bind_observed_repository();

-- 2. Reset publication history before looking up a newly bound repository when replacing an existing repo ID.
CREATE OR REPLACE FUNCTION software_publication_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_repo_first timestamptz;
  v_repo_known boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.visibility_revision := 0;
    IF NEW.publication_known IS NULL THEN
      NEW.publication_known := true;
    END IF;
    NEW.first_published_at := NULL;

    IF NEW.github_repo_id IS NOT NULL THEN
      SELECT first_published_at, publication_known
        INTO v_repo_first, v_repo_known
      FROM github_repositories
      WHERE repo_id = NEW.github_repo_id;

      IF FOUND THEN
        IF v_repo_first IS NOT NULL OR v_repo_known IS FALSE THEN
          NEW.first_published_at := v_repo_first;
          NEW.publication_known := v_repo_known;
        END IF;
      END IF;
    END IF;

    IF NEW.published IS TRUE AND NEW.publication_known IS TRUE AND NEW.first_published_at IS NULL THEN
      NEW.first_published_at := now();
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: clients cannot forge first_published_at, publication_known, or visibility_revision.
  NEW.first_published_at := OLD.first_published_at;
  NEW.publication_known := OLD.publication_known;
  NEW.visibility_revision := OLD.visibility_revision;

  IF NEW.github_repo_id IS DISTINCT FROM OLD.github_repo_id THEN
    IF OLD.github_repo_id IS NOT NULL THEN
      NEW.visibility_revision := OLD.visibility_revision + 1;
      NEW.publication_known := true;
      NEW.first_published_at := NULL;
    END IF;
    IF NEW.github_repo_id IS NOT NULL THEN
      SELECT first_published_at, publication_known
        INTO v_repo_first, v_repo_known
      FROM github_repositories
      WHERE repo_id = NEW.github_repo_id;

      IF FOUND AND (v_repo_first IS NOT NULL OR v_repo_known IS FALSE) THEN
        NEW.first_published_at := v_repo_first;
        NEW.publication_known := v_repo_known;
      END IF;
    END IF;
    IF NEW.published IS TRUE AND NEW.publication_known IS TRUE AND NEW.first_published_at IS NULL THEN
      NEW.first_published_at := now();
    END IF;
  END IF;

  IF OLD.published IS TRUE AND NEW.published IS FALSE THEN
    NEW.visibility_revision := GREATEST(NEW.visibility_revision, OLD.visibility_revision + 1);
  ELSIF OLD.published IS FALSE AND NEW.published IS TRUE THEN
    IF NEW.publication_known IS TRUE AND NEW.first_published_at IS NULL THEN
      NEW.first_published_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 3. Mirror publication history back to github_repositories even when BEFORE UPDATE triggers mutate first_published_at.
CREATE OR REPLACE FUNCTION software_sync_repo_publication()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_repo_id bigint;
  v_first timestamptz;
  v_known boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.github_repo_id, NEW.first_published_at, NEW.publication_known) IS NOT DISTINCT FROM (OLD.github_repo_id, OLD.first_published_at, OLD.publication_known) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_repo_id := OLD.github_repo_id;
    v_first := OLD.first_published_at;
    v_known := OLD.publication_known;
  ELSE
    v_repo_id := NEW.github_repo_id;
    v_first := NEW.first_published_at;
    v_known := NEW.publication_known;
  END IF;

  IF v_repo_id IS NOT NULL THEN
    UPDATE github_repositories
    SET first_published_at = CASE
          WHEN v_known IS FALSE THEN NULL
          WHEN first_published_at IS NOT NULL THEN first_published_at
          ELSE v_first
        END,
        publication_known = CASE
          WHEN publication_known IS FALSE OR v_known IS FALSE THEN false
          ELSE true
        END,
        updated_at = now()
    WHERE repo_id = v_repo_id;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_software_sync_repo_publication ON software;
CREATE TRIGGER trg_software_sync_repo_publication
  AFTER INSERT OR UPDATE OR DELETE ON software
  FOR EACH ROW EXECUTE FUNCTION software_sync_repo_publication();
