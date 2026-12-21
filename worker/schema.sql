-- stock-list schema
-- Run once via: wrangler d1 execute stock-list --file=./schema.sql --remote

CREATE TABLE IF NOT EXISTS items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  qty        INTEGER NOT NULL DEFAULT 0,   -- sold / ordered amount
  stock      INTEGER NOT NULL DEFAULT 0,   -- currently on hand
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_items_name ON items(name);
