"""Step 9: compare the reconstructed Cricsheet tables with the existing CSVs.

    python scripts/data_pipeline/compare.py

Input : data/results/clean_tables/{matches,deliveries}.csv     (column comparison)
        data/results/clean_tables/{innings,people,squads,wickets,fielders,
                                   officials,teams,venues}.csv  (cross-checks, below)
        data/raw/ilt20_season1-4_ball_by_ball.csv   (opened read-only)
        data/raw/ilt20_season1-4_matches.csv        (opened read-only)
Output: data/results/reports/
          comparison_report.md               readable summary
          comparison_columns.csv             per column: rows identical / different
          comparison_differences.csv         every differing cell
          comparison_difference_summary.csv  distinct (existing, Cricsheet) value pairs
          comparison_aggregates.csv          batting cards, innings totals, deliveries per match
          comparison_cross_checks.csv        every cross-check: compared / mismatched
          comparison_cross_check_details.csv every mismatch found by a cross-check

Cricsheet is the independent verification source. The existing CSV files
were obtained as a compiled dataset (docs/data.md, Data sources); agreement with
Cricsheet shows that their ball-by-ball facts match an independent public
source, not where the files were downloaded from.

The pipeline and this comparison cover Seasons 1-4 (2022/23-2025/26) only.

Of the 77 ball-by-ball columns, 49 can be derived from Cricsheet (BALL_MAP);
the other 28 are ball-tracking and player-profile attributes Cricsheet does
not contain (NOT_IN_CRICSHEET) and are not compared. All 24 match columns
are compared (MATCH_MAP).

Cross-checks of the ball-by-ball CSV against the other clean tables
(ball_cross_checks()):
  B1. innings totals   per innings: batting team, runs, wickets, legal balls,
                      extras, fours, sixes vs innings.csv
  B2. player ids      every striker, bowler and fielder id is a person in
                      people.csv, under one of the names that id has
  B3. squads          striker in the batting side's squad, bowler and
                      (non-substitute) fielder in the fielding side's squad,
                      for that match (squads.csv)
  B4. wickets         every wicket ball, its type and the player out vs
                      wickets.csv; the first fielder (name, id, substitute)
                      vs fielders.csv
Cross-checks of the matches CSV (match_cross_checks()):
  M1. teams and toss   team_1 / team_2 are the two sides with a squad in that
                       match (squads.csv) and known teams (teams.csv); the
                       toss winner and the winner are one of them
  M2. player of match  in one of that match's squads and a known person
                       (squads.csv, people.csv)
  M3. officials        umpire_1, umpire_2, tv_umpire, match_referee equal
                       officials.csv for that match and role, and are known
                       people (people.csv)
  M4. result           agrees with innings.csv: a win by runs goes to the side
                       batting first, by (target - 1, or first-innings runs)
                       minus second-innings runs; a win by wickets goes to the
                       side batting second, by 10 minus its wickets; a tie
                       has equal totals
  M5. venue and city   a venue in venues.csv (either name) and its city
They compare only; nothing is rebuilt or written besides the reports.

Exit code 0 when the only differences are KNOWN_DIFFERENCES and every
cross-check finds no mismatch.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402
from clean import VENUE_STD  # noqa: E402  (rule C7)

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

# existing ball-by-ball column -> clean deliveries column (m: = clean matches column)
BALL_MAP = {
    "season": "season", "season_no": "season_no", "match_id": "match_id",
    "start_date": "start_date", "match_number": "m:event_match_number",
    "event_stage": "m:event_stage", "venue": "venue", "city": "city", "innings": "innings_no",
    "delivery_number": "delivery_seq", "over": "over", "ball_in_over": "ball_in_over",
    "is_legal_delivery": "is_legal_delivery", "phase": "phase", "is_super_over": "is_super_over",
    "batting_team": "batting_team", "bowling_team": "bowling_team", "striker": "batter",
    "striker_id": "batter_id", "non_striker": "non_striker", "bowler": "bowler",
    "bowler_id": "bowler_id", "runs_off_bat": "runs_batter", "extras": "runs_extras",
    "runs_total": "runs_total", "wides": "extras_wides", "noballs": "extras_noballs",
    "byes": "extras_byes", "legbyes": "extras_legbyes", "is_boundary_4": "is_boundary_4",
    "is_boundary_6": "is_boundary_6", "non_boundary": "runs_non_boundary", "wicket": "is_wicket",
    "wicket_type": "wicket_kind", "player_dismissed": "player_out", "fielder_1": "fielder_1",
    "fielder_1_id": "fielder_1_id", "fielder_1_substitute": "fielder_1_substitute",
    "striker_balls_faced": "batter_balls_cum", "total_striker_runs": "batter_runs_cum",
    "player_out_runs": "player_out_runs", "player_out_balls_faced": "player_out_balls",
    "event": "m:event_name", "toss_winner": "m:toss_winner", "toss_decision": "m:toss_decision",
    "winner": "m:outcome_winner", "winner_runs": "m:outcome_by_runs",
    "winner_wickets": "m:outcome_by_wickets", "match_outcome": "m:outcome_result",
}
MATCH_MAP = {
    "match_id": "match_id", "season": "season", "start_date": "start_date",
    "event": "event_name", "venue": "venue", "match_number": "event_match_number",
    "toss_winner": "toss_winner", "toss_decision": "toss_decision",
    "player_of_match": "player_of_match", "winner": "outcome_winner",
    "winner_runs": "outcome_by_runs", "winner_wickets": "outcome_by_wickets",
    "outcome": "outcome_result", "team_1": "team_1", "team_2": "team_2", "city": "city",
    "end_date": "end_date", "scheduled_overs": "overs", "balls_per_over": "balls_per_over",
    "umpire_1": "umpire_1", "umpire_2": "umpire_2", "tv_umpire": "tv_umpire",
    "match_referee": "match_referee", "event_stage": "event_stage",
}
NOT_IN_CRICSHEET = [
    "has_tracking", "has_wagon", "ball_line", "ball_length", "shot_played", "shot_control",
    "shot_direction", "wagon_zone", "wagon_x", "wagon_y", "wagon_angle", "wagon_distance",
    "wagon_in_ring", "ball_timestamp", "win_probability", "predicted_score",
    "country_striker", "batting_style_striker", "bowling_style_striker", "playing_role_striker",
    "striker_age", "country_bowler", "batting_style_bowler", "bowling_style_bowler",
    "playing_role_bowler", "bowler_age", "wagon_x_rh", "wagon_angle_bin10",
]
# (column, existing value, Cricsheet value): the Abu Dhabi ground's two names.
KNOWN_DIFFERENCES = {("venue", "Zayed Cricket Stadium, Abu Dhabi", "Sheikh Zayed Stadium, Abu Dhabi")}
BALL_KEY = ["match_id", "innings", "delivery_number"]


def equal(a, b):
    """Element-wise equality; empty equals empty; numbers compared as numbers."""
    a, b = a.reset_index(drop=True), b.reset_index(drop=True)
    an, bn = pd.to_numeric(a, errors="coerce"), pd.to_numeric(b, errors="coerce")
    numeric = (an.notna() | a.isna()) & (bn.notna() | b.isna())
    if numeric.all():
        return pd.Series(np.isclose(an.astype(float), bn.astype(float), equal_nan=True))
    return (a.astype(str) == b.astype(str)) | (a.isna() & b.isna())


def compare(table, old, new, key, colmap):
    """Per-column comparison of two frames aligned on `key`."""
    o = old.sort_values(key).reset_index(drop=True)
    n = new.sort_values(key).reset_index(drop=True)
    if not all(equal(o[k], n[k]).all() for k in key):
        raise C.PipelineError("%s: keys do not align after sorting" % table)
    cols, diffs = [], []
    for col in colmap:
        eq = equal(o[col], n[col])
        cols.append({"table": table, "column": col, "cricsheet_source": colmap[col],
                     "rows_compared": len(o), "identical": int(eq.sum()),
                     "different": int((~eq).sum()),
                     "status": "identical" if eq.all() else "differs"})
        for i in np.flatnonzero(~eq.values):
            rec = {"table": table, "column": col, "existing": o.at[i, col], "cricsheet": n.at[i, col]}
            rec.update({k: o.at[i, k] for k in key})
            diffs.append(rec)
    return cols, diffs


def to_existing_schema(cm, cd):
    """Clean Cricsheet tables, Seasons 1-4, in the existing CSVs' column names."""
    cm = cm[cm.season.isin(C.HISTORICAL_SEASONS)]
    cd = cd[cd.season.isin(C.HISTORICAL_SEASONS)]
    mi = cm.set_index("match_id")
    balls = pd.DataFrame({
        col: (cd.match_id.map(mi[src[2:]]) if src.startswith("m:") else cd[src]).values
        for col, src in BALL_MAP.items()})
    matches = pd.DataFrame({col: cm[src].values for col, src in MATCH_MAP.items()})
    return balls, matches


def aggregates(old, new):
    """Batting cards, innings totals and deliveries per match from both sources."""
    rows = []

    def cmp(level, key, a, b):
        j = a.join(b, how="outer", lsuffix="_existing", rsuffix="_cricsheet")
        for metric in a.columns:
            x, y = j[metric + "_existing"], j[metric + "_cricsheet"]
            same = (x == y) & x.notna()
            rows.append({"level": level, "key": key, "metric": metric, "records": len(j),
                         "identical": int(same.sum()), "different": int((~same).sum())})

    def cards(d):
        d = d.assign(faced=(d.wides == 0).astype(int))
        return d.groupby(["match_id", "innings", "striker_id"]).agg(runs=("runs_off_bat", "sum"),
                                                                     balls=("faced", "sum"))
    cmp("batting card", "match+innings+striker_id", cards(old), cards(new))

    def totals(d):
        return d.groupby(["match_id", "innings"]).agg(runs=("runs_total", "sum"),
                                                      wickets=("wicket", "sum"),
                                                      legal_balls=("is_legal_delivery", "sum"),
                                                      extras=("extras", "sum"))
    cmp("innings total", "match+innings", totals(old), totals(new))
    cmp("match", "match_id", old.groupby("match_id").size().to_frame("deliveries"),
        new.groupby("match_id").size().to_frame("deliveries"))
    return pd.DataFrame(rows)


class Checks:
    """Collects cross-check results: one summary row per item, one details
    row per mismatch."""

    def __init__(self):
        self.rows, self.details = [], []

    def add(self, csv, check, item, table, compared, bad, note=""):
        self.rows.append({"primary_csv": csv, "check": check, "item": item, "clean_table": table,
                          "compared": int(compared), "mismatched": int(len(bad)), "note": note})
        for r in bad.to_dict("records"):
            self.details.append({"primary_csv": csv, "check": check, "item": item,
                                 "record": ", ".join("%s=%s" % (k, v) for k, v in r.items())})

    def frames(self):
        return (pd.DataFrame(self.rows),
                pd.DataFrame(self.details, columns=["primary_csv", "check", "item", "record"]))


def known_names(people):
    """Every name each person id appears under: {id: {names}}."""
    return {r.registry_id: set(str(r.names_in_archive).split(";")) for r in people.itertuples()}


def ball_cross_checks(X, ob, inn, people, squads, wickets, fielders):
    """Cross-checks B1-B4 of the ball-by-ball CSV (see the module docstring)."""
    def add(check, *a, **k):
        X.add("ball_by_ball", check, *a, **k)

    # 1. innings totals vs innings.csv. The CSV's `wicket` flag also marks
    # retired-hurt balls; innings.csv (rule C9) does not count them as wickets.
    key = ["match_id", "innings"]
    out = ob.wicket_type.ne("retired hurt")
    tot = (ob.assign(wickets=ob.wicket.where(out, 0))
             .groupby(key).agg(team=("batting_team", "first"), runs=("runs_total", "sum"),
                               wickets=("wickets", "sum"), legal_balls=("is_legal_delivery", "sum"),
                               extras=("extras", "sum"), fours=("is_boundary_4", "sum"),
                               sixes=("is_boundary_6", "sum")).reset_index())
    ci = inn.rename(columns={"innings_no": "innings"})
    j = tot.merge(ci, on=key, how="outer", suffixes=("", "_clean"), indicator=True)
    add("B1 innings totals", "innings in both", "innings", len(j),
        j[j._merge != "both"][key + ["_merge"]])
    j = j[j._merge == "both"]
    n_rh = int((ob.wicket_type == "retired hurt").sum())
    for m in ("team", "runs", "wickets", "legal_balls", "extras", "fours", "sixes"):
        bad = j[~equal(j[m], j[m + "_clean"]).values][key + [m, m + "_clean"]]
        note = ("CSV `wicket` also flags %d retired-hurt balls; they are not counted here, "
                "as in innings.csv" % n_rh) if m == "wickets" else ""
        add("B1 innings totals", m, "innings", len(j), bad, note)

    # 2. player ids vs people.csv
    known = known_names(people)
    for idc, namec in (("striker_id", "striker"), ("bowler_id", "bowler"), ("fielder_1_id", "fielder_1")):
        pairs = ob[[idc, namec]].dropna().drop_duplicates()
        add("B2 player ids", idc + " in people", "people", pairs[idc].nunique(),
            pairs[~pairs[idc].isin(known)].drop_duplicates(idc))
        ok = [nm in known.get(i, ()) for i, nm in zip(pairs[idc], pairs[namec])]
        add("B2 player ids", namec + " name of that id", "people", len(pairs), pairs[[not x for x in ok]])

    # 3. squads.csv: each player in the right side's squad for that match
    sq = squads[["match_id", "team", "player_id"]].drop_duplicates()
    subs = ob.fielder_1_substitute.fillna(0).astype(int) == 1
    for item, frame, idc, teamc, note in (
            ("striker in batting squad", ob, "striker_id", "batting_team", ""),
            ("bowler in fielding squad", ob, "bowler_id", "bowling_team", ""),
            ("fielder in fielding squad", ob[~subs], "fielder_1_id", "bowling_team",
             "%d substitute fielders are not squad members and are not checked" % int(subs.sum()))):
        k = frame[["match_id", teamc, idc]].dropna().drop_duplicates()
        k.columns = ["match_id", "team", "player_id"]
        m = k.merge(sq, how="left", indicator=True)
        add("B3 squads", item, "squads", len(k), m[m._merge == "left_only"].drop(columns="_merge"), note)

    # 4. wickets.csv and fielders.csv
    bkey = ["match_id", "innings", "delivery_number"]
    ren = {"innings_no": "innings", "delivery_seq": "delivery_number"}
    w = ob[ob.wicket == 1][bkey + ["wicket_type", "player_dismissed", "fielder_1",
                                   "fielder_1_id", "fielder_1_substitute"]]
    cw = wickets[wickets.wicket_seq == 1].rename(columns=ren)
    m = w.merge(cw, on=bkey, how="outer", indicator=True)
    add("B4 wickets", "wicket balls in both", "wickets", len(m), m[m._merge != "both"][bkey + ["_merge"]],
        "" if (wickets.wicket_seq > 1).sum() == 0 else
        "%d second wickets on a ball are in wickets.csv only" % int((wickets.wicket_seq > 1).sum()))
    m = m[m._merge == "both"]
    for item, a, b in (("wicket type", "wicket_type", "kind"), ("player out", "player_dismissed", "player_out")):
        add("B4 wickets", item, "wickets", len(m), m[~equal(m[a], m[b]).values][bkey + [a, b]])
    cf = fielders[(fielders.wicket_seq == 1) & (fielders.fielder_seq == 1)].rename(columns=ren)
    f = w.merge(cf[bkey + ["name", "name_id", "substitute"]], on=bkey, how="left")
    n_more = int((fielders.fielder_seq > 1).sum())
    for item, a, b in (("first fielder name", "fielder_1", "name"), ("first fielder id", "fielder_1_id", "name_id"),
                       ("first fielder substitute", "fielder_1_substitute", "substitute")):
        x, y = f[a], f[b]
        if item.endswith("substitute"):
            x, y = x.fillna(0), y.fillna(0)
        note = ("the CSV holds the first fielder only; %d further fielders are in fielders.csv only"
                % n_more) if item == "first fielder name" else ""
        add("B4 wickets", item, "fielders", len(f), f[~equal(x, y).values][bkey + [a, b]], note)


def match_cross_checks(X, om, inn, people, squads, officials, teams, venues):
    """Cross-checks M1-M5 of the matches CSV (see the module docstring)."""
    def add(check, *a, **k):
        X.add("matches", check, *a, **k)

    def failing(mask, cols):
        return om[~np.asarray(mask, dtype=bool)][["match_id"] + cols]

    # M1. teams and toss
    sides = squads.groupby("match_id").team.agg(lambda t: frozenset(t))
    two = list(zip(om.team_1, om.team_2))
    add("M1 teams and toss", "teams = the two squads", "squads", len(om),
        failing([sides.get(m) == frozenset(t) for m, t in zip(om.match_id, two)], ["team_1", "team_2"]))
    known_t = set(teams.team)
    add("M1 teams and toss", "teams are known teams", "teams", len(om),
        failing(om.team_1.isin(known_t) & om.team_2.isin(known_t), ["team_1", "team_2"]))
    add("M1 teams and toss", "toss winner is a side", "squads", len(om),
        failing([w in t for w, t in zip(om.toss_winner, two)], ["toss_winner"]))
    add("M1 teams and toss", "winner is a side", "squads", len(om),
        failing([pd.isna(w) or w in t for w, t in zip(om.winner, two)], ["winner"]),
        "%d matches have no winner (no result or tie)" % int(om.winner.isna().sum()))

    # M2. player of the match
    names = known_names(people)
    all_names = set().union(*names.values())
    squad_players = squads.groupby("match_id").player.agg(set)
    pom = om.player_of_match.notna()
    add("M2 player of match", "in a squad of that match", "squads", int(pom.sum()),
        failing([not p or n in squad_players.get(m, ()) for p, n, m
                 in zip(pom, om.player_of_match, om.match_id)], ["player_of_match"]),
        "%d match without a player of the match" % int((~pom).sum()))
    add("M2 player of match", "a known person", "people", int(pom.sum()),
        failing(~pom | om.player_of_match.isin(all_names), ["player_of_match"]))

    # M3. officials
    roles = {"umpire_1": ("umpires", 1), "umpire_2": ("umpires", 2),
             "tv_umpire": ("tv_umpires", 1), "match_referee": ("match_referees", 1)}
    for col, (role, seq) in roles.items():
        clean = (officials[(officials.role == role) & (officials.seq == seq)]
                 .set_index("match_id").name.reindex(om.match_id))
        empty = int(om[col].isna().sum())
        add("M3 officials", col, "officials", len(om),
            failing(equal(om[col], clean).values, [col]),
            ("%d matches without one in either source" % empty) if empty else "")
        add("M3 officials", col + " a known person", "people", int(om[col].notna().sum()),
            failing(om[col].isna() | om[col].isin(all_names), [col]))

    # M4. result vs innings totals (regular innings; super overs excluded)
    reg = inn[inn.super_over == 0]
    i1 = reg[reg.innings_no == 1].set_index("match_id")
    i2 = reg[reg.innings_no == 2].set_index("match_id")
    ok = []
    for r in om.itertuples():
        m = r.match_id
        if pd.notna(r.winner_runs):
            target = i2.target_runs.get(m)
            margin = (target - 1 if pd.notna(target) else i1.runs[m]) - i2.runs[m]
            ok.append(r.winner == i1.team[m] and margin == r.winner_runs)
        elif pd.notna(r.winner_wickets):
            ok.append(r.winner == i2.team[m] and 10 - i2.wickets[m] == r.winner_wickets)
        elif r.outcome == "tie":
            ok.append(m in i2.index and i1.runs[m] == i2.runs[m])
        else:
            ok.append(True)
    n_runs, n_wkts = int(om.winner_runs.notna().sum()), int(om.winner_wickets.notna().sum())
    add("M4 result", "winner and margin", "innings", len(om),
        failing(ok, ["winner", "winner_runs", "winner_wickets", "outcome"]),
        "%d won by runs, %d by wickets, %d tie, %d no result"
        % (n_runs, n_wkts, int((om.outcome == "tie").sum()), int((om.outcome == "no result").sum())))

    # M5. venue and city
    city = {}
    for a, b, c in zip(venues.venue, venues.venue_std, venues.city):
        city[a] = city[b] = c
    add("M5 venue and city", "venue is a known venue", "venues", len(om),
        failing(om.venue.isin(city), ["venue"]))
    add("M5 venue and city", "city is that venue's city", "venues", len(om),
        failing([city.get(v) == c for v, c in zip(om.venue, om.city)], ["venue", "city"]))


def md_table(df):
    out = ["| " + " | ".join(df.columns) + " |", "|" + "---|" * len(df.columns)]
    for r in df.itertuples(index=False):
        out.append("| " + " | ".join("" if pd.isna(v) else str(v) for v in r) + " |")
    return "\n".join(out)


def main():
    for t in ("matches", "deliveries"):
        C.require(C.CLEAN / (t + ".csv"), "clean.py")
    cm = C.read_table(C.CLEAN / "matches.csv")
    cd = C.read_table(C.CLEAN / "deliveries.csv", dtype={"actual_delivery": str})
    ob = C.read_table(C.EXISTING_BALLS)
    om = C.read_table(C.EXISTING_MATCHES)
    ct = {}
    for t in ("innings", "people", "squads", "wickets", "fielders", "officials", "teams", "venues"):
        C.require(C.CLEAN / (t + ".csv"), "clean.py")
        ct[t] = C.read_table(C.CLEAN / (t + ".csv"))
    X = Checks()
    ball_cross_checks(X, ob, ct["innings"], ct["people"], ct["squads"], ct["wickets"], ct["fielders"])
    match_cross_checks(X, om, ct["innings"], ct["people"], ct["squads"], ct["officials"],
                       ct["teams"], ct["venues"])
    xsum, xdet = X.frames()
    nb, nm = to_existing_schema(cm, cd)

    missing = [c for c in BALL_MAP if c not in ob.columns] + [c for c in MATCH_MAP if c not in om.columns]
    unmapped = sorted(set(ob.columns) - set(BALL_MAP) - set(NOT_IN_CRICSHEET))
    if missing or unmapped:
        raise C.PipelineError("existing CSV columns changed: missing %s, unmapped %s" % (missing, unmapped))

    # record sets
    ids_old, ids_new = set(om.match_id), set(nm.match_id)
    kb_old = set(map(tuple, ob[BALL_KEY].values.tolist()))
    kb_new = set(map(tuple, nb[BALL_KEY].values.tolist()))
    records = pd.DataFrame([
        {"record": "matches", "existing": len(ids_old), "cricsheet": len(ids_new),
         "in_both": len(ids_old & ids_new), "only_existing": len(ids_old - ids_new),
         "only_cricsheet": len(ids_new - ids_old)},
        {"record": "deliveries", "existing": len(ob), "cricsheet": len(nb),
         "in_both": len(kb_old & kb_new), "only_existing": len(kb_old - kb_new),
         "only_cricsheet": len(kb_new - kb_old)}])
    if ids_old != ids_new or kb_old != kb_new:
        C.write_csv(records, C.REPORTS / "comparison_records.csv")
        print(records.to_string(index=False))
        raise C.PipelineError("record sets differ - see reports/comparison_records.csv")

    bcols, bdiffs = compare("ball_by_ball", ob, nb, BALL_KEY, BALL_MAP)
    mcols, mdiffs = compare("matches", om, nm, ["match_id"], MATCH_MAP)
    cols = pd.DataFrame(bcols + mcols)
    diffs = pd.DataFrame(bdiffs + mdiffs, columns=["table", "column", "match_id", "innings",
                                                   "delivery_number", "existing", "cricsheet"])
    for c in ("innings", "delivery_number"):
        diffs[c] = diffs[c].astype("Int64")
    summary = (diffs.groupby(["table", "column", "existing", "cricsheet"], dropna=False)
                    .agg(rows=("match_id", "size"), matches=("match_id", "nunique")).reset_index())
    summary["known"] = [(c, e, s) in KNOWN_DIFFERENCES
                        for c, e, s in zip(summary.column, summary.existing, summary.cricsheet)]

    # venue names used by each source, and agreement once rule C7 (clean.py)
    # is applied to both sides
    std = cd[cd.season.isin(C.HISTORICAL_SEASONS)].sort_values(["match_id", "innings_no", "delivery_seq"])
    old_v = ob.sort_values(BALL_KEY).venue
    venue_std_same = int(equal(old_v.map(lambda v: VENUE_STD.get(v, v)), std.venue_std).sum())
    names = pd.concat([om.groupby("venue").match_id.nunique().rename("existing_matches"),
                       cm[cm.season.isin(C.HISTORICAL_SEASONS)].groupby("venue").match_id.nunique()
                       .rename("cricsheet_matches")], axis=1).fillna(0).astype(int)
    names.index.name = "venue"

    agg = aggregates(ob, nb)
    C.write_csv(records, C.REPORTS / "comparison_records.csv")
    C.write_csv(cols, C.REPORTS / "comparison_columns.csv")
    C.write_csv(diffs, C.REPORTS / "comparison_differences.csv")
    C.write_csv(summary, C.REPORTS / "comparison_difference_summary.csv")
    C.write_csv(agg, C.REPORTS / "comparison_aggregates.csv")
    C.write_csv(xsum, C.REPORTS / "comparison_cross_checks.csv")
    C.write_csv(xdet, C.REPORTS / "comparison_cross_check_details.csv")

    unknown = summary[~summary.known]
    x_ok = int(xsum.mismatched.sum()) == 0
    ok = unknown.empty and x_ok
    by_table = cols.groupby("table").agg(columns=("column", "size"),
                                         identical=("status", lambda s: int((s == "identical").sum())))
    L = ["# Cricsheet reconstruction vs existing Seasons 1-4 CSVs\n",
         "Generated by `scripts/data_pipeline/compare.py`. Cricsheet "
         "(https://cricsheet.org, ODC-BY 1.0) is the independent verification source. The "
         "existing CSV files were obtained as a compiled dataset (see docs/data.md, Data sources); "
         "agreement with Cricsheet shows that their ball-by-ball facts match an independent "
         "public source, not where the files were downloaded from. Both CSVs were opened "
         "read-only.\n",
         "**Result: %s**\n" % ("only the known venue-name difference; every cross-check agrees" if ok
                               else "UNEXPECTED DIFFERENCES - see below"),
         "## Records (Seasons 1-4)\n", md_table(records) + "\n",
         "## Columns\n", md_table(by_table.reset_index()) + "\n",
         "Ball-by-ball: %d of 77 columns are derivable from Cricsheet and compared. The other "
         "%d are ball-tracking and player-profile attributes not contained in Cricsheet, so "
         "they cannot be verified here: %s.\n" % (len(BALL_MAP), len(NOT_IN_CRICSHEET),
                                                  ", ".join(NOT_IN_CRICSHEET)),
         "Columns with differences:\n",
         md_table(cols[cols.status == "differs"][["table", "column", "rows_compared", "different"]]) + "\n",
         "## Differences by value\n", md_table(summary) + "\n",
         "Venue names used by each source (matches):\n", md_table(names.reset_index()) + "\n",
         "Cricsheet names the Abu Dhabi ground \"Sheikh Zayed Stadium, Abu Dhabi\" throughout; "
         "the existing CSV mostly uses its current name, \"Zayed Cricket Stadium, Abu Dhabi\". "
         "With the pipeline's venue standardisation (rule C7) applied to both sources, %d of "
         "%d delivery rows agree.\n" % (venue_std_same, len(ob)),
         "## Aggregates\n", md_table(agg) + "\n",
         "## Cross-checks against the other clean tables\n",
         "Both primary CSVs checked against the other clean tables: the ball-by-ball CSV (B1-B4) "
         "against `innings`, `people`, `squads`, `wickets` and `fielders`; the matches CSV (M1-M5) "
         "against `squads`, `teams`, `people`, `officials`, `innings` and `venues` (compare only; "
         "see the module docstring for each check).\n",
         md_table(xsum) + "\n",
         "Every mismatch: `reports/comparison_cross_check_details.csv`.\n",
         "Every differing cell: `reports/comparison_differences.csv`; per column: "
         "`reports/comparison_columns.csv`.\n"]
    if not ok:
        L.append("## Unexpected differences\n" + md_table(unknown) + "\n")
    C.write_text("\n".join(L), C.REPORTS / "comparison_report.md")

    print("Records: %d matches, %d deliveries in both; none only in one source"
          % (len(ids_old), len(ob)))
    for t, r in by_table.iterrows():
        print("  %-12s %2d columns compared, %2d identical" % (t, r.columns, r.identical))
    for r in summary.itertuples():
        print("  %s.%s: %d rows  existing %r  Cricsheet %r  %s"
              % (r.table, r.column, r.rows, r.existing, r.cricsheet, "(known)" if r.known else "UNEXPECTED"))
    print("  venue with rule C7 applied to both sources: %d / %d rows agree" % (venue_std_same, len(ob)))
    for r in agg.itertuples():
        print("  %-13s %-11s %5d / %5d identical" % (r.level, r.metric, r.identical, r.records))
    print("Cross-checks against the other clean tables:")
    for r in xsum.itertuples():
        print("  %-12s %-19s %-30s %5d compared, %d mismatched%s"
              % (r.primary_csv, r.check, r.item, r.compared, r.mismatched,
                 ("  (" + r.note + ")") if r.note else ""))
    print("Not in Cricsheet (not compared): %d columns" % len(NOT_IN_CRICSHEET))
    print("Result: %s -> %s" % ("OK, only the known venue difference; cross-checks agree" if ok
                                else "UNEXPECTED DIFFERENCES",
                                C.rel(C.REPORTS / "comparison_report.md")))
    return 0 if ok else 1


if __name__ == "__main__":
    C.run(main)
