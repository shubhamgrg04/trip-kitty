-- Accounts ------------------------------------------------------------------

CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- One row per passkey. A user can have several (one per device family).
CREATE TABLE credentials (
  id           TEXT PRIMARY KEY,          -- WebAuthn credential id (base64url)
  user_id      TEXT NOT NULL REFERENCES users(id),
  public_key   TEXT NOT NULL,             -- COSE public key (base64url)
  counter      INTEGER NOT NULL DEFAULT 0,
  transports   TEXT,                      -- JSON array
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX credentials_user ON credentials(user_id);

-- Short-lived WebAuthn challenges, deleted when used.
CREATE TABLE challenges (
  id         TEXT PRIMARY KEY,
  challenge  TEXT NOT NULL,
  kind       TEXT NOT NULL,               -- 'register' | 'login'
  payload    TEXT,                        -- JSON: pending user for 'register'
  expires_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,            -- SHA-256 of the cookie value
  user_id    TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- One-time links that let a signed-in user add a passkey on another device.
CREATE TABLE device_links (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);

-- Trips ---------------------------------------------------------------------

CREATE TABLE trips (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  emoji        TEXT NOT NULL,
  currency     TEXT NOT NULL,
  invite_token TEXT NOT NULL UNIQUE,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  archived_at  INTEGER
);

-- A person on a trip. user_id is NULL until that person joins with the invite link.
CREATE TABLE trip_members (
  id         TEXT PRIMARY KEY,
  trip_id    TEXT NOT NULL REFERENCES trips(id),
  name       TEXT NOT NULL,
  user_id    TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE INDEX trip_members_trip ON trip_members(trip_id);
CREATE INDEX trip_members_user ON trip_members(user_id);

-- Expenses and settle-up payments. Money is stored in minor units (paise, cents).
CREATE TABLE expenses (
  id           TEXT PRIMARY KEY,
  trip_id      TEXT NOT NULL REFERENCES trips(id),
  kind         TEXT NOT NULL DEFAULT 'expense',   -- 'expense' | 'settlement'
  description  TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  paid_by      TEXT NOT NULL REFERENCES trip_members(id),
  split_type   TEXT NOT NULL,                     -- 'equal' | 'exact' | 'shares' | 'percent'
  category     TEXT NOT NULL DEFAULT 'other',
  spent_on     TEXT NOT NULL,                     -- YYYY-MM-DD
  created_by   TEXT REFERENCES trip_members(id),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER
);
CREATE INDEX expenses_trip ON expenses(trip_id, spent_on);

CREATE TABLE expense_shares (
  expense_id   TEXT NOT NULL REFERENCES expenses(id),
  member_id    TEXT NOT NULL REFERENCES trip_members(id),
  amount_minor INTEGER NOT NULL,
  input_value  REAL,                              -- what the user typed: shares or percent
  PRIMARY KEY (expense_id, member_id)
);
CREATE INDEX expense_shares_member ON expense_shares(member_id);
