-- Software selection evidence fields, repository identity, publication history,
-- GitHub daily trending boards, star snapshots, utility reviews, and weekly jobs/issues.

CREATE TABLE IF NOT EXISTS github_repositories (
  repo_id bigint PRIMARY KEY CHECK (repo_id > 0),
  full_name text NOT NULL,
  verified_at timestamptz,
  watch_through date,
  auto_blocked_at timestamptz,
  auto_block_reason text NOT NULL DEFAULT '',
  first_published_at timestamptz,
  publication_known boolean NOT NULL DEFAULT true,
  current_review_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS github_path_bans (
  normalized_path text PRIMARY KEY,
  reason text NOT NULL DEFAULT '',
  banned_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS software_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repo_id bigint NOT NULL REFERENCES github_repositories(repo_id) ON DELETE CASCADE,
  policy_version text NOT NULL,
  evidence_hash text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'needs_review', 'rejected')),
  reason_codes text[] NOT NULL DEFAULT '{}'::text[],
  facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  reviewer_kind text NOT NULL CHECK (reviewer_kind IN ('auto', 'human')),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, policy_version, evidence_hash)
);

CREATE INDEX IF NOT EXISTS software_reviews_repo_idx
  ON software_reviews (repo_id, reviewed_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'github_repositories_current_review_fk'
  ) THEN
    ALTER TABLE github_repositories
      ADD CONSTRAINT github_repositories_current_review_fk
      FOREIGN KEY (current_review_id) REFERENCES software_reviews(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Incremental nullable/safe columns on software.
-- Existing rows are marked publication_known = false first; new rows default to true.
ALTER TABLE software
  ADD COLUMN IF NOT EXISTS github_repo_id bigint REFERENCES github_repositories(repo_id),
  ADD COLUMN IF NOT EXISTS first_published_at timestamptz,
  ADD COLUMN IF NOT EXISTS publication_known boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS visibility_revision integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS github_archived boolean,
  ADD COLUMN IF NOT EXISTS repo_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS release_tag text,
  ADD COLUMN IF NOT EXISTS release_published_at timestamptz,
  ADD COLUMN IF NOT EXISTS release_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS packages_checked_version text,
  ADD COLUMN IF NOT EXISTS packages_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS supported_os text[],
  ADD COLUMN IF NOT EXISTS ui_modes text[],
  ADD COLUMN IF NOT EXISTS ui_source text,
  ADD COLUMN IF NOT EXISTS content_modified_at timestamptz;

UPDATE software SET publication_known = false WHERE publication_known IS NULL;
ALTER TABLE software ALTER COLUMN publication_known SET NOT NULL;
ALTER TABLE software ALTER COLUMN publication_known SET DEFAULT true;

CREATE UNIQUE INDEX IF NOT EXISTS software_github_repo_id_uidx
  ON software (github_repo_id)
  WHERE github_repo_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS software_first_published_at_idx
  ON software (first_published_at)
  WHERE first_published_at IS NOT NULL;

ALTER TABLE software_packages
  ADD COLUMN IF NOT EXISTS verified_repo_url text,
  ADD COLUMN IF NOT EXISTS verified_arch text;

-- Enforce first_published_at immutability, unknown-history preservation, and visibility_revision increments.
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

DROP TRIGGER IF EXISTS trg_software_publication_guard ON software;
CREATE TRIGGER trg_software_publication_guard
  BEFORE INSERT OR UPDATE ON software
  FOR EACH ROW EXECUTE FUNCTION software_publication_guard();

-- Mirror publication history back to github_repositories on insert, update, and delete.
CREATE OR REPLACE FUNCTION software_sync_repo_publication()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_repo_id bigint;
  v_first timestamptz;
  v_known boolean;
BEGIN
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
  AFTER INSERT OR UPDATE OF github_repo_id, first_published_at, publication_known OR DELETE ON software
  FOR EACH ROW EXECUTE FUNCTION software_sync_repo_publication();

CREATE TABLE IF NOT EXISTS github_board_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  board_day date NOT NULL,
  attempt integer NOT NULL CHECK (attempt >= 1),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('valid', 'valid_empty', 'failed')),
  source_url text NOT NULL,
  body_hash text NOT NULL DEFAULT '',
  reason_code text NOT NULL DEFAULT '',
  UNIQUE (board_day, attempt)
);

CREATE UNIQUE INDEX IF NOT EXISTS github_board_runs_valid_day_uidx
  ON github_board_runs (board_day)
  WHERE status IN ('valid', 'valid_empty');

CREATE TABLE IF NOT EXISTS github_board_entries (
  run_id bigint NOT NULL REFERENCES github_board_runs(id) ON DELETE CASCADE,
  source_position integer NOT NULL CHECK (source_position >= 1),
  observed_name text NOT NULL,
  repo_id bigint REFERENCES github_repositories(repo_id) ON DELETE SET NULL,
  verify_status text NOT NULL DEFAULT 'pending' CHECK (verify_status IN ('pending', 'verified', 'failed', 'blocked')),
  verified_at timestamptz,
  PRIMARY KEY (run_id, source_position)
);

CREATE INDEX IF NOT EXISTS github_board_entries_repo_idx
  ON github_board_entries (repo_id)
  WHERE repo_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS github_star_daily (
  repo_id bigint NOT NULL REFERENCES github_repositories(repo_id) ON DELETE CASCADE,
  sample_day date NOT NULL,
  stars bigint NOT NULL CHECK (stars >= 0),
  sampled_at timestamptz NOT NULL,
  PRIMARY KEY (repo_id, sample_day)
);

CREATE INDEX IF NOT EXISTS github_star_daily_day_repo_idx
  ON github_star_daily (sample_day, repo_id);

CREATE TABLE IF NOT EXISTS weekly_scheduler_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  last_checked_minute timestamptz,
  board_enabled boolean NOT NULL DEFAULT false,
  stars_enabled boolean NOT NULL DEFAULT false,
  issue_enabled boolean NOT NULL DEFAULT false,
  last_poll_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO weekly_scheduler_state (id, board_enabled, stars_enabled, issue_enabled)
VALUES (1, false, false, false)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS weekly_jobs (
  job_key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('board', 'resolve', 'review', 'stars', 'issue', 'write', 'publish')),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'running', 'retry_wait', 'succeeded', 'published', 'failed', 'no_material', 'missed')
  ),
  due_at timestamptz NOT NULL,
  deadline timestamptz,
  next_attempt_at timestamptz NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  attempt_limit integer NOT NULL DEFAULT 3 CHECK (attempt_limit >= 1),
  run_token uuid,
  lease_until timestamptz,
  last_error_code text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS weekly_jobs_ready_idx
  ON weekly_jobs (next_attempt_at, job_key)
  WHERE status IN ('queued', 'retry_wait');

CREATE INDEX IF NOT EXISTS weekly_jobs_lease_idx
  ON weekly_jobs (lease_until, job_key)
  WHERE status = 'running';

CREATE TABLE IF NOT EXISTS weekly_issues (
  week_start date PRIMARY KEY,
  week_end date NOT NULL,
  input_hash text NOT NULL,
  snapshot_at timestamptz NOT NULL,
  prompt_version text NOT NULL,
  template_version text NOT NULL,
  covered_days date[] NOT NULL DEFAULT '{}'::date[],
  missing_days date[] NOT NULL DEFAULT '{}'::date[],
  source_run_ids bigint[] NOT NULL DEFAULT '{}'::bigint[],
  board_software_ids integer[] NOT NULL DEFAULT '{}'::integer[],
  new_software_ids integer[] NOT NULL DEFAULT '{}'::integer[],
  growth_software_ids integer[] NOT NULL DEFAULT '{}'::integer[],
  status text NOT NULL DEFAULT 'frozen' CHECK (status IN ('frozen', 'empty', 'published')),
  empty_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS weekly_issue_items (
  week_start date NOT NULL REFERENCES weekly_issues(week_start) ON DELETE CASCADE,
  software_id integer NOT NULL,
  repo_id bigint NOT NULL,
  review_id bigint,
  visibility_revision integer NOT NULL,
  slug text NOT NULL,
  name text NOT NULL,
  repository_url text NOT NULL,
  platform text NOT NULL DEFAULT '',
  pushed_at timestamptz,
  days_on_board integer NOT NULL DEFAULT 0,
  first_day date,
  last_day date,
  first_pos integer,
  board_days date[] NOT NULL DEFAULT '{}'::date[],
  start_stars bigint,
  start_sampled_at timestamptz,
  end_stars bigint,
  end_sampled_at timestamptz,
  delta_7d bigint,
  first_published_at timestamptz,
  summaries jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (week_start, software_id)
);

CREATE TABLE IF NOT EXISTS weekly_issue_locales (
  week_start date NOT NULL REFERENCES weekly_issues(week_start) ON DELETE CASCADE,
  locale text NOT NULL CHECK (locale IN ('en', 'zh', 'ja', 'ko', 'es', 'de')),
  input_hash text NOT NULL,
  published_at timestamptz NOT NULL,
  title text NOT NULL,
  intro text NOT NULL,
  cards jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (week_start, locale)
);

CREATE TABLE IF NOT EXISTS weekly_drafts (
  week_start date NOT NULL REFERENCES weekly_issues(week_start) ON DELETE CASCADE,
  input_hash text NOT NULL,
  locale text NOT NULL CHECK (locale IN ('en', 'zh', 'ja', 'ko', 'es', 'de')),
  batch integer NOT NULL CHECK (batch >= 0),
  intro text NOT NULL DEFAULT '',
  cards jsonb NOT NULL DEFAULT '[]'::jsonb,
  model text NOT NULL DEFAULT '',
  skipped_empty boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (week_start, input_hash, locale, batch)
);

-- Serialize due-job enqueueing via the single scheduler state row and Asia/Shanghai calendar.
CREATE OR REPLACE FUNCTION enqueue_due_weekly_jobs(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  v_state weekly_scheduler_state%ROWTYPE;
  v_minute timestamptz := date_trunc('minute', p_now);
  v_local timestamp := p_now AT TIME ZONE 'Asia/Shanghai';
  v_day date := v_local::date;
  v_start_day date;
  v_d date;
  v_due timestamptz;
  v_deadline timestamptz;
  v_cutoff timestamptz;
  v_monday date;
  v_prev_monday date;
  v_inserted integer := 0;
  v_rows integer := 0;
BEGIN
  SELECT * INTO v_state
  FROM weekly_scheduler_state
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  UPDATE weekly_scheduler_state
  SET last_poll_at = GREATEST(COALESCE(last_poll_at, p_now), p_now),
      updated_at = now()
  WHERE id = 1;

  -- Close expired windows and exhausted running leases even within the same minute.
  UPDATE weekly_jobs
  SET status = 'missed',
      run_token = NULL,
      lease_until = NULL,
      last_error_code = CASE WHEN last_error_code = '' THEN 'window_expired' ELSE last_error_code END,
      updated_at = now()
  WHERE kind IN ('board', 'stars', 'resolve')
    AND status IN ('queued', 'retry_wait', 'running')
    AND deadline IS NOT NULL
    AND deadline <= p_now
    AND (status <> 'running' OR lease_until <= p_now);

  UPDATE weekly_jobs
  SET status = 'failed',
      run_token = NULL,
      lease_until = NULL,
      last_error_code = CASE WHEN last_error_code = '' THEN 'lease_exhausted' ELSE last_error_code END,
      updated_at = now()
  WHERE status = 'running'
    AND lease_until <= p_now
    AND attempt_count >= attempt_limit;

  IF v_state.last_checked_minute IS NOT NULL AND v_minute <= v_state.last_checked_minute THEN
    RETURN 0;
  END IF;

  v_start_day := CASE
    WHEN v_state.last_checked_minute IS NULL THEN v_day
    ELSE GREATEST((v_state.last_checked_minute AT TIME ZONE 'Asia/Shanghai')::date, v_day - 7)
  END;

  IF v_state.board_enabled THEN
    v_d := v_start_day;
    WHILE v_d <= v_day LOOP
      v_due := (v_d::timestamp + time '22:00') AT TIME ZONE 'Asia/Shanghai';
      v_deadline := ((v_d + 1)::timestamp) AT TIME ZONE 'Asia/Shanghai';
      IF v_due <= p_now AND p_now < v_deadline THEN
        INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, payload)
        VALUES ('board/' || v_d::text, 'board', 'queued', v_due, v_deadline, v_due, 3, jsonb_build_object('boardDay', v_d::text))
        ON CONFLICT (job_key) DO NOTHING;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_inserted := v_inserted + v_rows;
      ELSIF v_state.last_checked_minute IS NOT NULL AND v_due > v_state.last_checked_minute AND p_now >= v_deadline THEN
        INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, last_error_code, payload)
        VALUES ('board/' || v_d::text, 'board', 'missed', v_due, v_deadline, v_deadline, 3, 'window_expired', jsonb_build_object('boardDay', v_d::text))
        ON CONFLICT (job_key) DO NOTHING;
      END IF;
      v_d := v_d + 1;
    END LOOP;
  END IF;

  IF v_state.stars_enabled THEN
    v_d := v_start_day;
    WHILE v_d <= v_day LOOP
      v_due := (v_d::timestamp) AT TIME ZONE 'Asia/Shanghai';
      v_deadline := (v_d::timestamp + time '00:30') AT TIME ZONE 'Asia/Shanghai';
      IF v_due <= p_now AND p_now < v_deadline THEN
        INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, payload)
        SELECT
          'stars/' || v_d::text || '/' || g.repo_id::text,
          'stars',
          'queued',
          v_due,
          v_deadline,
          v_due,
          3,
          jsonb_build_object('sampleDay', v_d::text, 'repoId', g.repo_id::text)
        FROM github_repositories g
        WHERE g.auto_blocked_at IS NULL
          AND g.watch_through IS NOT NULL
          AND g.watch_through >= v_d
          AND NOT EXISTS (
            SELECT 1 FROM github_star_daily d
            WHERE d.repo_id = g.repo_id AND d.sample_day = v_d
          )
        ON CONFLICT (job_key) DO NOTHING;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_inserted := v_inserted + v_rows;
      ELSIF v_state.last_checked_minute IS NOT NULL AND v_due > v_state.last_checked_minute AND p_now >= v_deadline THEN
        INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, last_error_code, payload)
        SELECT
          'stars/' || v_d::text || '/' || g.repo_id::text,
          'stars',
          'missed',
          v_due,
          v_deadline,
          v_deadline,
          3,
          'window_expired',
          jsonb_build_object('sampleDay', v_d::text, 'repoId', g.repo_id::text)
        FROM github_repositories g
        WHERE g.auto_blocked_at IS NULL
          AND g.watch_through IS NOT NULL
          AND g.watch_through >= v_d
          AND NOT EXISTS (
            SELECT 1 FROM github_star_daily d
            WHERE d.repo_id = g.repo_id AND d.sample_day = v_d
          )
        ON CONFLICT (job_key) DO NOTHING;
      END IF;
      v_d := v_d + 1;
    END LOOP;
  END IF;

  IF v_state.issue_enabled THEN
    v_monday := v_day - (EXTRACT(ISODOW FROM v_day)::int - 1);
    v_prev_monday := v_monday - 7;
    v_due := (v_monday::timestamp + time '09:00') AT TIME ZONE 'Asia/Shanghai';
    v_cutoff := v_due + interval '24 hours';
    IF p_now >= v_due AND p_now < v_cutoff THEN
      INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, payload)
      VALUES ('issue/' || v_prev_monday::text, 'issue', 'queued', v_due, NULL, v_due, 3, jsonb_build_object('weekStart', v_prev_monday::text))
      ON CONFLICT (job_key) DO NOTHING;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_inserted := v_inserted + v_rows;
    ELSIF v_state.last_checked_minute IS NOT NULL AND v_due > v_state.last_checked_minute AND p_now >= v_cutoff THEN
      INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, last_error_code, payload)
      VALUES ('issue/' || v_prev_monday::text, 'issue', 'failed', v_due, NULL, p_now, 3, 'manual_confirmation_required', jsonb_build_object('weekStart', v_prev_monday::text))
      ON CONFLICT (job_key) DO NOTHING;
    END IF;
  END IF;

  UPDATE weekly_scheduler_state
  SET last_checked_minute = v_minute,
      updated_at = now()
  WHERE id = 1;

  RETURN v_inserted;
END;
$$;
