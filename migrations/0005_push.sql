-- Notifications on phones (Web Push).

-- One row per browser or installed app that turned notifications on. The push
-- service gives each one an endpoint URL; p256dh and auth are the keys its
-- messages are encrypted with. A device that signs in to another account moves
-- here with it.
CREATE TABLE push_subscriptions (
  endpoint     TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  p256dh       TEXT NOT NULL,              -- base64url
  auth         TEXT NOT NULL,              -- base64url
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);

-- Keys the server makes for itself on first use, so a deploy needs no setup.
-- 'vapid': the key pair that signs every push, as JSON. Changing it stops every
-- existing subscription working until each phone opens the app again.
CREATE TABLE server_keys (
  name       TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
