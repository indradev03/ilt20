"""One-off data migration to feature pipeline v2 (audit of 2026-12-10).

    python scripts/database/rebuild_v2.py

1. Rebuild Seasons 1-4 batting cards from the CSV with scorecard-exact
   logic (no-ball runs, wides not faced, full innings totals, correct
   dismissal credit, zero-ball innings, crease-order batting positions).
2. Re-key every collection to the extended alias table (names.ALIASES),
   so e.g. "AD Russell" (S1-4) and "Andre Russell" (S5) are one player.
3. Re-ingest completed Season-5 matches (official dot balls, not-outs).

Predictions and evaluations are NOT modified (immutable). Back up first:
data/backups/2026-12-10_v2_migration/ holds the pre-migration state.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))   # project root

import pandas as pd

from ilt20 import config, db, historical, ingest, names


def rebuild_s14_cards(d):
    balls = historical.load_balls()
    cards = historical.build_batting_cards(balls)
    d.batting_cards.delete_many({"source": config.S14_SOURCE})
    d.historical_innings.delete_many({"source": config.S14_SOURCE})
    docs = []
    for rec in cards.to_dict("records"):
        rec["date"] = rec.pop("start_date")
        rec["source"] = config.S14_SOURCE
        rec["created_at"] = pd.Timestamp.utcnow()
        docs.append(rec)
    db.insert_many(d.batting_cards, docs)
    db.insert_many(d.historical_innings, [dict(x) for x in docs])
    return {"s1_4_cards": len(docs), "runs": int(cards["runs"].sum())}


def rekey(d):
    moved = {}
    for coll, fields in [("batting_cards", ["player_key"]),
                         ("historical_innings", ["player_key"]),
                         ("wagon_shots", ["player_key"]),
                         ("ball_by_ball", ["striker_key", "non_striker_key"])]:
        for field in fields:
            for old in d[coll].distinct(field):
                new = names.canon_key(old) if old else old
                if new and new != old:
                    r = d[coll].update_many({field: old}, {"$set": {field: new}})
                    moved[f"{coll}.{field}: {old} -> {new}"] = r.modified_count
    # players registry is unique on player_key: merge stale variants
    for p in list(d.players.find()):
        new = names.canon_key(p["player_key"])
        if new and new != p["player_key"]:
            if d.players.find_one({"player_key": new}):
                d.players.delete_one({"_id": p["_id"]})
            else:
                d.players.update_one({"_id": p["_id"]},
                                     {"$set": {"player_key": new}})
            moved[f"players: {p['player_key']} -> {new}"] = 1
    return moved


def reingest_s5(d):
    out = []
    for m in d.matches.find({"season": config.SEASON5_LABEL,
                             "status": "completed"}).sort("date", 1):
        r = ingest.ingest_match(m["source_match_id"])
        out.append((m["source_match_id"], r.get("status"), r.get("cards")))
    return out


def main():
    d = db.get_db()
    print("1. S1-4 cards:", rebuild_s14_cards(d))
    moved = rekey(d)
    print(f"2. re-keyed {len(moved)} name variants")
    for k, v in sorted(moved.items()):
        print("   ", k, v)
    res = reingest_s5(d)
    print("3. S5 re-ingest:", res)
    bad = [r for r in res if r[1] != "ingested"]
    if bad:
        print("   WARNING - not re-ingested:", bad)


if __name__ == "__main__":
    main()
