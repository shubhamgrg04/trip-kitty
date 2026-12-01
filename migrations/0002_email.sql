-- Email sign-in codes: a backup for when a passkey is not to hand.

-- Stored lower-case. Required for new accounts; accounts made before this are
-- asked for one the next time they open the app, so it stays nullable here.
ALTER TABLE users ADD COLUMN email TEXT;
CREATE UNIQUE INDEX users_email ON users(email);

-- One row per code sent. Only a hash of the code is kept. Rows stay for a day
-- after they are made so the sending limits can count them.
CREATE TABLE email_codes (
  id          TEXT PRIMARY KEY,           -- handed to the browser that asked; never in the email
  purpose     TEXT NOT NULL,              -- 'signup' | 'login' | 'change'
  email       TEXT NOT NULL,
  -- login: the account it opens (NULL when no account uses the address; no email is sent then).
  -- change: the signed-in account that asked. signup: NULL.
  user_id     TEXT REFERENCES users(id),
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0, -- wrong and right tries, counted before checking
  ip          TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  verified_at INTEGER,                    -- signup: code was right, passkey not made yet
  used_at     INTEGER
);
CREATE INDEX email_codes_email ON email_codes(email, created_at);
CREATE INDEX email_codes_ip ON email_codes(ip, created_at);
