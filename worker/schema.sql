-- hermes schema (shared D1 with sales-notes, but separate tables)
-- Run once against database 521747c3-78af-4dd7-b720-8008e79cf56c:
--   wrangler d1 execute hermes --file=./schema.sql --remote

CREATE TABLE IF NOT EXISTS hermes_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  qty        INTEGER NOT NULL DEFAULT 0,   -- sold / ordered amount
  stock      INTEGER NOT NULL DEFAULT 0,   -- currently on hand
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_hermes_items_name ON hermes_items(name);
