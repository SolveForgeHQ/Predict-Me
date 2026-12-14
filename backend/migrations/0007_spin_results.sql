-- Daily spin wheel results table.
-- One spin per wallet × chain × UTC day (YYYY-MM-DD).
-- UNIQUE (wallet, chain, spin_date) guarantees race-safe single spin per day.

CREATE TABLE IF NOT EXISTS spin_results (
  id         INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  wallet     TEXT    NOT NULL,
  chain      TEXT    NOT NULL,
  spin_date  TEXT    NOT NULL, -- UTC YYYY-MM-DD
  points     INTEGER NOT NULL,
  created_at INTEGER NOT NULL, -- Unix seconds

  UNIQUE (wallet, chain, spin_date)
);

CREATE INDEX IF NOT EXISTS idx_spin_results_wallet_chain
  ON spin_results (wallet, chain);
