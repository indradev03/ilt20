
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402
from compare import BALL_MAP, MATCH_MAP, to_existing_schema  # noqa: E402

import numpy as np  # noqa: E402

MERGED = C.RESULTS / "merged_tables"


def whole_numbers_as_int(df):
    """Float columns holding only whole numbers (floats because of empty
    cells) are written as integers: 20 rather than 20.0."""
    df = df.copy()
    for c in df.columns:
        v = df[c]
        if v.dtype.kind == "f" and np.all(np.mod(v.dropna(), 1) == 0):
            df[c] = v.astype("Int64")
    return df


def merge(cm, cd):
    """The two merged tables, from clean matches and deliveries."""
    balls, matches = to_existing_schema(cm, cd)

    # standardised venue name (rule C7) instead of the source spelling
    std = cm.set_index("match_id").venue_std
    matches["venue"] = matches.match_id.map(std).values
    balls["venue"] = balls.match_id.map(std).values

    matches = matches[list(MATCH_MAP)].sort_values("match_id", kind="stable")
    balls = balls[list(BALL_MAP)].sort_values(
        ["start_date", "match_id", "innings", "delivery_number"], kind="stable")
    return (whole_numbers_as_int(matches.reset_index(drop=True)),
            whole_numbers_as_int(balls.reset_index(drop=True)))


def main():
    for t in ("matches", "deliveries"):
        C.require(C.CLEAN / (t + ".csv"), "clean.py")
    cm = C.read_table(C.CLEAN / "ilt20_season1-4_matches.csv")
    cd = C.read_table(C.CLEAN / "deliveries.csv", dtype={"actual_delivery": str})
    matches, balls = merge(cm, cd)

    C.write_csv(matches, MERGED / "ilt20_season1-4_matches.csv")
    C.write_csv(balls, MERGED / "ilt20_season1-4_ball_by_ball.csv")

    seasons = matches.groupby("season").size()
    print("Merged clean tables (Seasons 1-4):")
    print("  %-40s %6d rows  %2d columns" % (C.rel(MERGED / "ilt20_season1-4_matches.csv"), len(matches), matches.shape[1]))
    print("  %-40s %6d rows  %2d columns" % (C.rel(MERGED / "ilt20_season1-4_ball_by_ball.csv"), len(balls), balls.shape[1]))
    print("  matches per season: %s" % ", ".join("%s %d" % (s, n) for s, n in seasons.items()))
    print("Not produced (not in the clean tables): 28 ball-tracking and player-profile columns")
    return 0


if __name__ == "__main__":
    C.run(main)
