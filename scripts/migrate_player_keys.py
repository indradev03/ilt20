"""One-off migration: rename player_key variants to canonical keys after
alias-table updates. Idempotent - safe to re-run."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ilt20 import db, names


def main():
    d = db.get_db()
    variants = {}
    for coll, field in [("batting_cards", "player_key"),
                        ("historical_innings", "player_key"),
                        ("wagon_shots", "player_key"),
                        ("ball_by_ball", "striker_key")]:
        for k in d[coll].distinct(field):
            ck = names.canon_key(k) if k else k
            if ck and ck != k:
                variants.setdefault(k, set()).add(ck)
    print("variants found:", variants)
    for old, canons in variants.items():
        for canon in canons:
            for coll, field in [
                ("batting_cards", "player_key"),
                ("historical_innings", "player_key"),
                ("wagon_shots", "player_key"),
                ("ball_by_ball", "striker_key"),
                ("ball_by_ball", "non_striker_key"),
            ]:
                r = d[coll].update_many({field: old}, {"$set": {field: canon}})
                if r.modified_count:
                    print(coll, field, old, "->", canon, r.modified_count)


if __name__ == "__main__":
    main()
