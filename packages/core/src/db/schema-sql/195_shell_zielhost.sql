-- Der Zielhost eines Shell-Jobs wird vor dem Claim festgelegt.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS target_hostname TEXT;
CREATE INDEX IF NOT EXISTS idx_shell_jobs_pending_zielhost ON shell_jobs (project, target_hostname, created_at) WHERE status = 'pending';
