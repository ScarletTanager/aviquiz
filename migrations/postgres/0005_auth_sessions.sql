-- Session credentials are authenticated ciphertext. Browser cookies contain only opaque IDs.
CREATE TABLE auth_login_transactions (
  state_hash TEXT PRIMARY KEY NOT NULL,
  browser_hash TEXT NOT NULL,
  payload TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX auth_login_expiry_idx ON auth_login_transactions(expires_at);
CREATE TABLE auth_sessions (
  id_hash TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  token_expires_at BIGINT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_until BIGINT NOT NULL DEFAULT 0,
  revoked_at BIGINT,
  revocation_pending INTEGER NOT NULL DEFAULT 0 CHECK(revocation_pending IN (0,1)),
  revoke_after BIGINT NOT NULL DEFAULT 0,
  revoke_attempts INTEGER NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL
);
CREATE INDEX auth_session_expiry_idx ON auth_sessions(expires_at);
CREATE INDEX auth_session_revocation_idx ON auth_sessions(revocation_pending,revoke_after);
