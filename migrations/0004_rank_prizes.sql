ALTER TABLE draws ADD COLUMN rank_prizes TEXT NOT NULL DEFAULT '[]';

CREATE TABLE draw_winners_new (
  draw_id TEXT NOT NULL REFERENCES draws(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  place INTEGER NOT NULL CHECK(place BETWEEN 1 AND 10),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(draw_id,place),
  UNIQUE(draw_id,entry_id)
);

INSERT INTO draw_winners_new(draw_id,entry_id,place,created_at)
SELECT draw_id,entry_id,place,created_at FROM draw_winners;

DROP TABLE draw_winners;
ALTER TABLE draw_winners_new RENAME TO draw_winners;
