-- Security hardening tables & indexes.
-- Ensures sessions table exists (previously only defined in schema.ts)
-- and adds lookup indexes for wallet-scoped queries and session expiry.

CREATE TABLE IF NOT EXISTS sessions (
  jti            TEXT    PRIMARY KEY,
  wallet_address TEXT    NOT NULL,
  issued_at      INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chain_events_chain_wallet
  ON chain_events (chain, wallet);

CREATE INDEX IF NOT EXISTS idx_market_cache_chain_market_id
  ON market_cache (chain, market_id);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
  ON sessions (expires_at);
