CREATE TABLE IF NOT EXISTS submission_notices (
  repo_id bigint PRIMARY KEY REFERENCES github_repositories(repo_id) ON DELETE CASCADE,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS submission_mail_attempts (
  attempted_at timestamptz NOT NULL DEFAULT now()
);
