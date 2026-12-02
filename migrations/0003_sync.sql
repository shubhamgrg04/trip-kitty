-- Offline-first sync.

-- Goes up by one with every change to the trip, its people or its expenses.
-- A phone sends the versions it has and gets back only the trips that moved.
ALTER TABLE trips ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Each phone or browser that syncs. Its changes are numbered 1, 2, 3...;
-- last_mutation_id is the newest one dealt with, so a change that arrives twice
-- (say, the reply to the first attempt was lost) is applied once.
CREATE TABLE sync_clients (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id),
  last_mutation_id INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX sync_clients_user ON sync_clients(user_id);
