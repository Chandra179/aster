-- Muted blogs ("Mute" in the Sources sheet), kept per account so the choice follows the visitor between devices.
-- A row is kept after an unmute (muted = 0) so the newest change wins between devices, like read and saved posts.
CREATE TABLE muted_sources (
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  muted INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source)
);
