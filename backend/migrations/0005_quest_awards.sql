-- Quest awards table.
-- One row per wallet × quest × period.
-- period_key is either 'once' (lifetime quests) or an ISO week ID like '2026-W44' (weekly quests).
-- The UNIQUE constraint makes INSERT OR IGNORE idempotent — no double-awards ever.

CREATE TABLE IF NOT EXISTS quest_awards (
  id          INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  wallet      TEXT    NOT NULL,
  chain       TEXT    NOT NULL,
  quest_id    TEXT    NOT NULL,
  period_key  TEXT    NOT NULL,  -- 'once' or '2026-W44'
  points      INTEGER NOT NULL,
  awarded_at  INTEGER NOT NULL,  -- Unix seconds

  UNIQUE (wallet, chain, quest_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_quest_awards_wallet_chain
  ON quest_awards (wallet, chain);
