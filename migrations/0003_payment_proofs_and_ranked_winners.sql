ALTER TABLE entries ADD COLUMN payment_proof TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS draw_winners (
  draw_id TEXT NOT NULL REFERENCES draws(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  place INTEGER NOT NULL CHECK(place BETWEEN 1 AND 3),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(draw_id,place),
  UNIQUE(draw_id,entry_id)
);

INSERT OR IGNORE INTO draw_winners(draw_id,entry_id,place)
SELECT id,winner_entry_id,1 FROM draws WHERE winner_entry_id IS NOT NULL;
