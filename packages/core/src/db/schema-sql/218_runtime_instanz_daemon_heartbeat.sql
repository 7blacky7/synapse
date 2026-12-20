-- P35-T46: Lebenszeichen gehören zum konkreten geclaimten Runtime-Daemon.
ALTER TABLE runtime_instanz_daemon_zugaenge
  ADD COLUMN IF NOT EXISTS daemon_id TEXT;
