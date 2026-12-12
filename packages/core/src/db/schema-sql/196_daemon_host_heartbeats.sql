-- Hostgenauer Daemon-Status, ohne den älteren projektweiten Statusvertrag zu verändern.
CREATE TABLE IF NOT EXISTS daemon_host_heartbeats (
  project TEXT NOT NULL,
  hostname TEXT NOT NULL,
  daemon_pid INTEGER,
  last_seen TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (project, hostname)
);
