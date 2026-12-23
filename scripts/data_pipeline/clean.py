"""Steps 5-6: clean and standardise the parsed tables.

    python scripts/data_pipeline/clean.py

Input : data/working/converted_tables/*.csv (from parse_json.py)
        data/raw/player_register/people.csv (Cricsheet player register)
Output: data/results/clean_tables/*.csv
        data/results/reports/cleaning_log.csv
        data/results/reports/missing_values.csv
        data/results/reports/duplicate_checks.csv

Principles
  * No record is removed. Every clean table has exactly the rows of its
    parsed table (checked at the end; the step stops otherwise).
  * Source values are kept. Standardised values go into new columns
    (`<column>_std`, `<column>_id`), so every change stays traceable.
  * Missing values are not imputed. Each empty cell is classified
    (missing_values.csv). The only fill is rule C3: Cricsheet leaves out
    extras keys whose value is zero, so an absent key means 0.
  * Duplicates are reported, never dropped automatically
    (duplicate_checks.csv). Repeated-looking deliveries (two dot balls in
    a row, a wide followed by a re-bowled ball) are legitimate cricket
    records.
  * Every rule writes a row to cleaning_log.csv: rule id, table, column,
    rows affected and the reason.

Rules (ids are used in the log and in docs/data.md, Data pipeline)
  C1  text: Unicode NFC, trim and collapse whitespace in every text cell
  C2  flags: JSON `true` -> 1, absent -> 0 (super_over, non_boundary,
      fielder substitute); review_umpires_call -> 1/0 on reviewed
      deliveries only, empty otherwise
  C3  extras: absent wides/noballs/byes/legbyes -> 0 (structural zero)
  C4  dates: "dates" list -> start_date, end_date (ISO, strictly parsed)
  C5  season number: 2022/23 -> 1 ... 2025/26 -> 4
  C6  teams: *_std columns; "Sharjah Warriors" -> "Sharjah Warriorz"
  C7  venue: venue_std; "Sheikh Zayed Stadium, Abu Dhabi" ->
      "Zayed Cricket Stadium, Abu Dhabi"
  C8  people: Cricsheet registry id on every person column (*_id) - the
      identity key - and one display name per id (*_std): the archive's own
      name when the id has one name, else the register's display name
      (e.g. "Harmeet Singh (2)" -> "Harmeet Singh"). The register's
      unique_name ("Wasim Akram (2)") is a global disambiguator and is kept
      in people.csv only.
  C9  deliveries: match context, batting/bowling team, legal-ball flag,
      phase, boundary flags, first wicket and fielder, running batter totals
  C10 matches: officials as columns, result type, margin type, play-off flag
  C11 innings: totals computed from the deliveries
"""
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

TABLES = ("matches", "officials", "squads", "registry", "innings", "powerplays",
          "deliveries", "wickets", "fielders", "replacements")

# C6: the Sharjah franchise appears as "Sharjah Warriors" in 2022/23-2023/24
# and "Sharjah Warriorz" in 2024/25-2025/26 (one franchise, renamed). Same mapping
# as ilt20/names.py TEAM_ALIASES; the later name matches the official feeds.
TEAM_STD = {"Sharjah Warriors": "Sharjah Warriorz"}
# C7: Cricsheet's name for the Abu Dhabi ground; the ground's current name is
# used by the official ILT20 feeds, ilt20/names.py VENUE_ALIASES and the
# existing Seasons 1-4 CSVs. All other venue names are kept as they are.
VENUE_STD = {"Sheikh Zayed Stadium, Abu Dhabi": "Zayed Cricket Stadium, Abu Dhabi"}

BOWLER_WICKETS = {"bowled", "caught", "caught and bowled", "lbw", "stumped", "hit wicket"}
NOT_DISMISSALS = {"retired hurt"}       # batter may return; not a fall of wicket


def phase_of(over, super_over):
    """Same definition as the existing Seasons 1-4 CSVs (overs counted from 0):
    0-5 powerplay, 6-15 middle, 16-19 death."""
    if super_over:
        return "super_over"
    return "powerplay" if over <= 5 else ("middle" if over <= 15 else "death")


class Log:
    def __init__(self):
        self.rows = []

    def add(self, rule, table, column, affected, action, reason):
        self.rows.append({"rule": rule, "table": table, "column": column,
                          "rows_affected": int(affected), "action": action, "reason": reason})


def norm_text(v):
    if isinstance(v, str):
        return unicodedata.normalize("NFC", " ".join(v.split()))
    return v


def flag(series, name):
    """JSON true / absent -> 1 / 0. Any other value stops the step."""
    ok = series.isna() | series.astype(str).eq("True")
    if not ok.all():
        raise C.PipelineError("%s holds values other than true/absent: %s"
                              % (name, series[~ok].unique()[:5]))
    return series.notna().astype(int)


def std_col(df, col, mapping, log, rule, table, reason):
    out = df[col].map(lambda v: mapping.get(v, v) if isinstance(v, str) else v)
    log.add(rule, table, col + "_std", ((out != df[col]) & df[col].notna()).sum(),
            "new column (source column kept)", reason)
    return out


# ---------------------------------------------------------------------------
def main():
    for t in TABLES:
        C.require(C.CONVERTED / (t + ".csv"), "parse_json.py")
    C.require(C.REGISTER_PEOPLE, "check_files.py")
    T = {t: C.read_table(C.CONVERTED / (t + ".csv"),
                         dtype={"actual_delivery": str} if t == "deliveries" else None)
         for t in TABLES}
    parsed_rows = {t: len(df) for t, df in T.items()}
    parsed = {t: df.copy() for t, df in T.items()}
    log = Log()

    # C1 text ---------------------------------------------------------------
    for t, df in T.items():
        changed = 0
        for col in df.columns:
            if df[col].dtype == object:
                new = df[col].map(norm_text)
                changed += int(((new != df[col]) & df[col].notna()).sum())
                df[col] = new
        log.add("C1", t, "all text columns", changed, "normalised in place",
                "Unicode NFC, trimmed, single spaces (0 = source already clean)")

    # C2 flags --------------------------------------------------------------
    inn, dl, fl = T["innings"], T["deliveries"], T["fielders"]
    inn["super_over"] = flag(inn["super_over"], "innings.super_over")
    log.add("C2", "innings", "super_over", inn["super_over"].sum(), "true->1, absent->0",
            "Cricsheet writes super_over only on super-over innings")
    dl["runs_non_boundary"] = flag(dl["runs_non_boundary"], "deliveries.runs_non_boundary")
    log.add("C2", "deliveries", "runs_non_boundary", dl["runs_non_boundary"].sum(),
            "true->1, absent->0", "set only when 4 or 6 runs were run, not a boundary")
    reviewed = dl["review_by"].notna()
    uc = flag(dl["review_umpires_call"], "deliveries.review_umpires_call").astype("Int64")
    dl["review_umpires_call"] = uc.where(reviewed, pd.NA)
    log.add("C2", "deliveries", "review_umpires_call", reviewed.sum(),
            "true->1, absent->0 on reviewed deliveries; empty when no review",
            "key present only on umpire's-call reviews")
    fl["substitute"] = flag(fl["substitute"], "fielders.substitute")
    log.add("C2", "fielders", "substitute", fl["substitute"].sum(), "true->1, absent->0",
            "key present only for substitute fielders")

    # C3 structural zeros -----------------------------------------------------
    for col in ("extras_wides", "extras_noballs", "extras_byes", "extras_legbyes"):
        n = int(dl[col].isna().sum())
        dl[col] = dl[col].fillna(0).astype(int)
        log.add("C3", "deliveries", col, n, "absent -> 0",
                "Cricsheet omits extras keys whose value is zero (structural zero, not unknown)")

    # C4 dates, C5 season -------------------------------------------------------
    m = T["matches"]
    parts = m["dates"].str.split(";")
    m["n_dates"] = parts.map(len)
    m["start_date"] = pd.to_datetime(parts.map(lambda p: p[0]), format="%Y-%m-%d").dt.strftime("%Y-%m-%d")
    m["end_date"] = pd.to_datetime(parts.map(lambda p: p[-1]), format="%Y-%m-%d").dt.strftime("%Y-%m-%d")
    log.add("C4", "matches", "start_date, end_date", len(m), "new columns",
            "from the JSON dates list, parsed strictly as YYYY-MM-DD")
    unknown = set(m["season"]) - set(C.SEASONS)
    if unknown:
        raise C.PipelineError("seasons not in common.SEASONS: %s" % unknown)
    m["season_no"] = m["season"].map(C.SEASONS)
    log.add("C5", "matches", "season_no", len(m), "new column", "2022/23 = 1 ... 2025/26 = 4")

    # C6 teams, C7 venue ----------------------------------------------------------
    team_reason = "franchise renamed Sharjah Warriors -> Sharjah Warriorz (one franchise)"
    for col in ("team_1", "team_2", "toss_winner", "outcome_winner", "outcome_eliminator"):
        m[col + "_std"] = std_col(m, col, TEAM_STD, log, "C6", "matches", team_reason)
    for t in ("innings", "squads", "replacements"):
        T[t]["team_std"] = std_col(T[t], "team", TEAM_STD, log, "C6", t, team_reason)
    m["venue_std"] = std_col(m, "venue", VENUE_STD, log, "C7", "matches",
                             "ground's current name (official ILT20 feeds, existing CSVs)")

    # C8 people ---------------------------------------------------------------------
    reg = T["registry"]
    register = C.read_table(C.REGISTER_PEOPLE, dtype=str)
    register = register.set_index("identifier")
    lookup = {(r.match_id, r.name): r.registry_id for r in reg.itertuples()}
    std_name = {}
    for pid, names in reg.groupby("registry_id")["name"]:
        counts = names.value_counts()
        display = register["name"].get(pid)
        std_name[pid] = display if (len(counts) > 1 and display in counts.index) \
            else counts.index[0]

    def attach(df, table, col, prefix=None, match_col="match_id"):
        prefix = prefix or col
        ids = [lookup.get((mid, n)) if isinstance(n, str) else None
               for mid, n in zip(df[match_col], df[col])]
        df[prefix + "_id"] = ids
        df[prefix + "_std"] = [std_name.get(i, n) if i else n for i, n in zip(ids, df[col])]
        has = df[col].notna()
        log.add("C8", table, prefix + "_id", (df[prefix + "_id"].notna() & has).sum(),
                "new column", "Cricsheet registry id from the match's info.registry.people")
        log.add("C8", table, prefix + "_std", ((df[prefix + "_std"] != df[col]) & has).sum(),
                "new column (source column kept)",
                "one display name per id (rows where it differs from the source name)")

    for col in ("batter", "non_striker", "bowler"):
        attach(dl, "deliveries", col)
    attach(T["wickets"], "wickets", "player_out")
    attach(fl, "fielders", "name")
    attach(T["squads"], "squads", "player")
    attach(T["officials"], "officials", "name")
    attach(T["replacements"], "replacements", "player_in")
    attach(T["replacements"], "replacements", "player_out")
    attach(m, "matches", "player_of_match")
    for t in ("squads", "officials"):     # parse_json already took these ids from the registry
        if not (T[t]["registry_id"].fillna("") == T[t][("player" if t == "squads" else "name") + "_id"].fillna("")).all():
            raise C.PipelineError("%s: registry ids disagree between parse and clean" % t)
        T[t] = T[t].drop(columns="registry_id")

    # C9 deliveries --------------------------------------------------------------------
    teams = m.set_index("match_id")[["team_1", "team_2", "team_1_std", "team_2_std"]]
    inn_i = inn.set_index(["match_id", "innings_no"])
    key = list(zip(dl["match_id"], dl["innings_no"]))
    dl["batting_team"] = [inn_i.at[k, "team"] for k in key]
    dl["batting_team_std"] = [inn_i.at[k, "team_std"] for k in key]
    other = {mid: (r.team_1, r.team_2, r.team_1_std, r.team_2_std) for mid, r in teams.iterrows()}
    dl["bowling_team"] = [o[1] if o[0] == b else o[0]
                          for o, b in zip(dl["match_id"].map(other), dl["batting_team"])]
    dl["bowling_team_std"] = dl["bowling_team"].map(lambda v: TEAM_STD.get(v, v))
    dl["is_super_over"] = [int(inn_i.at[k, "super_over"]) for k in key]
    ctx = m.set_index("match_id")[["season", "season_no", "start_date", "venue", "venue_std", "city"]]
    for col in ctx.columns:
        dl[col] = dl["match_id"].map(ctx[col])
    dl["is_legal_delivery"] = ((dl.extras_wides == 0) & (dl.extras_noballs == 0)).astype(int)
    dl["phase"] = [phase_of(o, s) for o, s in zip(dl["over"], dl["is_super_over"])]
    dl["is_boundary_4"] = ((dl.runs_batter == 4) & (dl.runs_non_boundary == 0)).astype(int)
    dl["is_boundary_6"] = ((dl.runs_batter == 6) & (dl.runs_non_boundary == 0)).astype(int)

    k3 = ["match_id", "innings_no", "delivery_seq"]
    w1 = T["wickets"][T["wickets"].wicket_seq == 1].set_index(k3)
    f1 = fl[(fl.wicket_seq == 1) & (fl.fielder_seq == 1)].set_index(k3)
    idx = pd.MultiIndex.from_frame(dl[k3])
    dl["is_wicket"] = (dl["n_wickets"] > 0).astype(int)
    dl["wicket_kind"] = w1["kind"].reindex(idx).values
    for c in ("player_out", "player_out_id", "player_out_std"):
        dl[c] = w1[c].reindex(idx).values
    dl["is_dismissal"] = (dl["wicket_kind"].notna() & ~dl["wicket_kind"].isin(NOT_DISMISSALS)).astype(int)
    dl["is_bowler_wicket"] = dl["wicket_kind"].isin(BOWLER_WICKETS).astype(int)
    for src, dst in (("name", "fielder_1"), ("name_id", "fielder_1_id"),
                     ("name_std", "fielder_1_std"), ("substitute", "fielder_1_substitute")):
        dl[dst] = f1[src].reindex(idx).values
    dl["fielder_1_substitute"] = dl["fielder_1_substitute"].astype("Int64")

    dl = dl.sort_values(k3).reset_index(drop=True)
    b_runs, b_balls, po_runs, po_balls = [], [], [], []
    for _, g in dl.groupby(["match_id", "innings_no"], sort=False):
        runs, balls = {}, {}
        for s, ns, rb, wd, po in zip(g.batter, g.non_striker, g.runs_batter, g.extras_wides, g.player_out):
            runs[s] = runs.get(s, 0) + int(rb)
            balls[s] = balls.get(s, 0) + int(wd == 0)        # wides are not balls faced
            runs.setdefault(ns, 0)
            balls.setdefault(ns, 0)
            b_runs.append(runs[s])
            b_balls.append(balls[s])
            po_runs.append(runs.get(po, 0) if isinstance(po, str) else None)
            po_balls.append(balls.get(po, 0) if isinstance(po, str) else None)
    dl["batter_runs_cum"], dl["batter_balls_cum"] = b_runs, b_balls
    dl["player_out_runs"] = pd.array(po_runs, dtype="Int64")
    dl["player_out_balls"] = pd.array(po_balls, dtype="Int64")
    log.add("C9", "deliveries", "derived columns", len(dl), "new columns",
            "match context, teams, is_legal_delivery (no wide/no-ball), phase, boundary flags "
            "(4/6 off the bat, not run), first wicket and fielder, is_dismissal (not retired "
            "hurt), running batter runs/balls (wides not counted as balls faced)")
    dl = dl[[
        "match_id", "innings_no", "delivery_seq", "season", "season_no", "start_date",
        "venue", "venue_std", "city", "is_super_over", "batting_team", "batting_team_std",
        "bowling_team", "bowling_team_std", "over", "ball_in_over", "actual_delivery", "phase",
        "is_legal_delivery", "batter", "batter_id", "batter_std", "non_striker", "non_striker_id",
        "non_striker_std", "bowler", "bowler_id", "bowler_std", "runs_batter", "runs_extras",
        "runs_total", "extras_wides", "extras_noballs", "extras_byes", "extras_legbyes",
        "runs_non_boundary", "is_boundary_4", "is_boundary_6", "n_wickets", "is_wicket",
        "wicket_kind", "is_dismissal", "is_bowler_wicket", "player_out", "player_out_id",
        "player_out_std", "fielder_1", "fielder_1_id", "fielder_1_std", "fielder_1_substitute",
        "batter_runs_cum", "batter_balls_cum", "player_out_runs", "player_out_balls",
        "review_by", "review_umpire", "review_batter", "review_decision", "review_umpires_call",
        "review_type", "n_replacements"]]
    T["deliveries"] = dl

    # C10 matches ------------------------------------------------------------------------
    off = T["officials"]
    slots = {("umpires", 1): "umpire_1", ("umpires", 2): "umpire_2", ("tv_umpires", 1): "tv_umpire",
             ("reserve_umpires", 1): "reserve_umpire", ("match_referees", 1): "match_referee"}
    extra = off[[(r, s) not in slots for r, s in zip(off.role, off.seq)]]
    if len(extra):
        raise C.PipelineError("officials beyond the column slots: %s" % extra.head().to_dict("records"))
    for (role, seq), col in slots.items():
        sel = off[(off.role == role) & (off.seq == seq)].set_index("match_id")["name"]
        m[col] = m["match_id"].map(sel)
    m["result_type"] = np.where(m.outcome_result.eq("tie"), "tie",
                                np.where(m.outcome_result.eq("no result"), "no result",
                                         np.where(m.outcome_winner.notna(), "win", "unknown")))
    m["margin_type"] = np.where(m.outcome_by_runs.notna(), "runs",
                                np.where(m.outcome_by_wickets.notna(), "wickets",
                                         np.where(m.outcome_eliminator.notna(), "super over", None)))
    m["is_playoff"] = m["event_stage"].notna().astype(int)
    log.add("C10", "matches", "officials, result_type, margin_type, is_playoff", len(m),
            "new columns", "officials pivoted from officials.csv; result and margin from outcome")

    # C11 innings totals --------------------------------------------------------------------
    g = dl.groupby(["match_id", "innings_no"])
    tot = pd.DataFrame({"runs": g.runs_total.sum(), "wickets": g.is_dismissal.sum(),
                        "legal_balls": g.is_legal_delivery.sum(), "extras": g.runs_extras.sum(),
                        "fours": g.is_boundary_4.sum(), "sixes": g.is_boundary_6.sum()})
    tot["overs_bowled"] = (tot.legal_balls // 6).astype(str) + "." + (tot.legal_balls % 6).astype(str)
    inn = inn.join(tot, on=["match_id", "innings_no"])
    T["innings"] = inn
    log.add("C11", "innings", "runs, wickets, legal_balls, extras, fours, sixes, overs_bowled",
            len(inn), "new columns", "summed from deliveries (wickets exclude retired hurt)")

    # reference tables ----------------------------------------------------------------------
    people = build_people(T, register)
    venues = (m.groupby(["venue_registry_id", "venue", "venue_std", "city"])
               .agg(n_matches=("match_id", "size"), first_date=("start_date", "min"),
                    last_date=("start_date", "max")).reset_index())
    tm = pd.concat([m[["season", "team_1", "team_1_std"]].set_axis(["season", "team", "team_std"], axis=1),
                    m[["season", "team_2", "team_2_std"]].set_axis(["season", "team", "team_std"], axis=1)])
    teams_t = (tm.groupby(["team", "team_std"])
                 .agg(n_matches=("season", "size"),
                      seasons=("season", lambda s: ";".join(sorted(set(s))))).reset_index())

    # missing values and duplicates ------------------------------------------------------------
    missing = missing_report(parsed, T, people)
    dups = duplicate_report(T)

    # row conservation ----------------------------------------------------------------------------
    for t in TABLES:
        if len(T[t]) != parsed_rows[t]:
            raise C.PipelineError("%s: %d rows after cleaning, %d parsed - a record was lost"
                                  % (t, len(T[t]), parsed_rows[t]))
        log.add("-", t, "(rows)", 0, "rows removed: 0",
                "%d parsed rows, %d clean rows" % (parsed_rows[t], len(T[t])))

    for t in TABLES:
        C.write_csv(T[t], C.CLEAN / (t + ".csv"))
    C.write_csv(people, C.CLEAN / "people.csv")
    C.write_csv(venues, C.CLEAN / "venues.csv")
    C.write_csv(teams_t, C.CLEAN / "teams.csv")
    C.write_csv(pd.DataFrame(log.rows), C.REPORTS / "cleaning_log.csv")
    C.write_csv(missing, C.REPORTS / "missing_values.csv")
    C.write_csv(dups, C.REPORTS / "duplicate_checks.csv")

    print("Cleaned %d tables, no rows removed:" % len(TABLES))
    for t in TABLES:
        print("  %-17s %7d rows  %2d columns" % (t + ".csv", len(T[t]), T[t].shape[1]))
    print("  %-17s %7d rows  (one per Cricsheet person id)" % ("people.csv", len(people)))
    print("  %-17s %7d rows" % ("venues.csv", len(venues)))
    print("  %-17s %7d rows" % ("teams.csv", len(teams_t)))
    print("Rules applied: %d log rows -> %s" % (len(log.rows), C.rel(C.REPORTS / "cleaning_log.csv")))
    unclassified = missing[missing.category == "UNCLASSIFIED"]
    print("Missing values: %d columns with empty cells, %d unclassified"
          % ((missing.missing_clean > 0).sum(), len(unclassified)))
    integ = dups[dups.kind == "integrity"]
    print("Duplicate checks: %d integrity checks, %d found duplicates; none removed"
          % (len(integ), (integ.duplicates > 0).sum()))
    return 0


def build_people(T, register):
    """One row per Cricsheet person id seen in the archive."""
    reg = T["registry"].merge(T["matches"][["match_id", "season"]], on="match_id")
    p = (reg.groupby("registry_id")
            .agg(names_in_archive=("name", lambda s: ";".join(sorted(set(s)))),
                 n_names=("name", "nunique"), n_matches=("match_id", "nunique"),
                 first_season=("season", "min"), last_season=("season", "max")).reset_index())
    sq, dl, off = T["squads"], T["deliveries"], T["officials"]
    p["squad_matches"] = p.registry_id.map(sq.groupby("player_id").match_id.nunique()).fillna(0).astype(int)
    p["balls_faced_rows"] = p.registry_id.map(dl.groupby("batter_id").size()).fillna(0).astype(int)
    p["balls_bowled_rows"] = p.registry_id.map(dl.groupby("bowler_id").size()).fillna(0).astype(int)
    p["official_matches"] = p.registry_id.map(off.groupby("name_id").match_id.nunique()).fillna(0).astype(int)
    p["teams_std"] = p.registry_id.map(sq.groupby("player_id").team_std.agg(lambda s: ";".join(sorted(set(s)))))
    p["in_register"] = p.registry_id.isin(register.index).astype(int)
    for src, dst in (("name", "register_name"), ("unique_name", "register_unique_name"),
                     ("key_cricinfo", "key_cricinfo")):
        p[dst] = p.registry_id.map(register[src])
    return p


# Why a cell may be empty, per (table, column). A rule is a category, or a
# function of the table returning a category per row for mixed columns.
NA, NR = "not applicable", "not recorded by source"
def _review(df):
    return np.where(df["review_by"].notna(), NR, NA)
MISSING_RULES = {
    ("matches", "event_match_number"): (NA, "play-off matches are identified by event_stage"),
    ("matches", "event_stage"): (NA, "league matches have no stage"),
    ("matches", "outcome_winner"): (NA, "tie or no result"),
    ("matches", "outcome_winner_std"): (NA, "tie or no result"),
    ("matches", "outcome_by_runs"): (NA, "margin given in wickets, or tie / no result"),
    ("matches", "outcome_by_wickets"): (NA, "margin given in runs, or tie / no result"),
    ("matches", "outcome_result"): (NA, "set only for a tie or no result"),
    ("matches", "outcome_eliminator"): (NA, "set only when a super over decided a tie"),
    ("matches", "outcome_eliminator_std"): (NA, "set only when a super over decided a tie"),
    ("matches", "margin_type"): (NA, "no result"),
    ("matches", "player_of_match"): (NR, "no award in the no-result match"),
    ("matches", "player_of_match_id"): (NR, "no award in the no-result match"),
    ("matches", "player_of_match_std"): (NR, "no award in the no-result match"),
    ("matches", "tv_umpire"): (NR, "official not listed in the source"),
    ("matches", "reserve_umpire"): (NR, "official not listed in the source"),
    ("innings", "target_runs"): (NA, "the first innings has no target"),
    ("innings", "target_overs"): (NA, "the first innings has no target"),
    ("deliveries", "wicket_kind"): (NA, "no wicket on the delivery"),
    ("deliveries", "player_out"): (NA, "no wicket on the delivery"),
    ("deliveries", "player_out_id"): (NA, "no wicket on the delivery"),
    ("deliveries", "player_out_std"): (NA, "no wicket on the delivery"),
    ("deliveries", "player_out_runs"): (NA, "no wicket on the delivery"),
    ("deliveries", "player_out_balls"): (NA, "no wicket on the delivery"),
    ("deliveries", "fielder_1"): (NA, "no wicket, or a dismissal without a fielder"),
    ("deliveries", "fielder_1_id"): (NA, "no wicket, or a dismissal without a fielder"),
    ("deliveries", "fielder_1_std"): (NA, "no wicket, or a dismissal without a fielder"),
    ("deliveries", "fielder_1_substitute"): (NA, "no wicket, or a dismissal without a fielder"),
    ("deliveries", "review_by"): (NA, "no review on the delivery"),
    ("deliveries", "review_batter"): (NA, "no review on the delivery"),
    ("deliveries", "review_decision"): (NA, "no review on the delivery"),
    ("deliveries", "review_umpires_call"): (NA, "no review on the delivery"),
    ("deliveries", "review_umpire"): (_review, "no review; or reviewed but umpire not named"),
    ("deliveries", "review_type"): (_review, "no review; or reviewed but review type not given"),
    ("replacements", "team"): (NA, "role replacements carry no team"),
    ("replacements", "team_std"): (NA, "role replacements carry no team"),
    ("replacements", "role"): (NA, "match (impact player) replacements carry no role"),
    ("people", "key_cricinfo"): (NR, "no ESPNcricinfo key in the Cricsheet register"),
    ("people", "teams_std"): (NA, "match officials, who are in no squad"),
}
# Parsed columns that are empty only because the JSON omitted a zero/false key.
FILLED = {("deliveries", c) for c in ("extras_wides", "extras_noballs", "extras_byes",
                                      "extras_legbyes", "runs_non_boundary")} | \
         {("innings", "super_over"), ("fielders", "substitute")}


def missing_report(parsed, clean, people):
    rows = []
    tables = dict(clean, people=people)
    for t, df in tables.items():
        src = parsed.get(t)
        for col in df.columns:
            n_clean = int(df[col].isna().sum())
            n_src = int(src[col].isna().sum()) if src is not None and col in src.columns else None
            if (t, col) in FILLED:
                cats = {"structural zero (filled with 0, rule C2/C3)": n_src}
                handling = "filled with 0"
                why = "Cricsheet omits keys whose value is zero or false"
            elif n_clean == 0:
                continue
            elif (t, col) in MISSING_RULES:
                rule, why = MISSING_RULES[(t, col)]
                if callable(rule):
                    cat = pd.Series(rule(df))[df[col].isna().values]
                    cats = cat.value_counts().to_dict()
                else:
                    cats = {rule: n_clean}
                handling = "kept empty (not imputed)"
            else:
                cats, handling, why = {"UNCLASSIFIED": n_clean}, "kept empty", "no rule - review"
            for cat, n in cats.items():
                rows.append({"table": t, "column": col, "rows": len(df),
                             "missing_parsed": n_src, "missing_clean": n_clean,
                             "category": cat, "category_rows": int(n or 0),
                             "pct_rows": round(100.0 * (n or 0) / max(len(df), 1), 2),
                             "handling": handling, "explanation": why})
    out = pd.DataFrame(rows)
    out["missing_parsed"] = out["missing_parsed"].astype("Int64")
    return out


def duplicate_report(T):
    rows = []

    def add(check, table, key, records, dup, note, kind="integrity"):
        rows.append({"check": check, "kind": kind, "table": table, "key": key,
                     "records": records, "duplicates": int(dup), "action": "none removed",
                     "note": note})

    keys = {"matches": ["match_id"], "officials": ["match_id", "role", "seq"],
            "squads": ["match_id", "team", "seq"], "registry": ["match_id", "name"],
            "innings": ["match_id", "innings_no"], "powerplays": ["match_id", "innings_no", "seq"],
            "deliveries": ["match_id", "innings_no", "delivery_seq"],
            "wickets": ["match_id", "innings_no", "delivery_seq", "wicket_seq"],
            "fielders": ["match_id", "innings_no", "delivery_seq", "wicket_seq", "fielder_seq"],
            "replacements": ["match_id", "innings_no", "delivery_seq", "seq"]}
    for t, k in keys.items():
        df = T[t]
        add("primary key unique", t, "+".join(k), len(df), df.duplicated(k).sum(),
            "each record identified once")
        add("identical rows", t, "all columns", len(df), df.duplicated().sum(),
            "exact copies of a whole row")
    sq = T["squads"]
    add("player listed once per match", "squads", "match_id+player_id", len(sq),
        sq.duplicated(["match_id", "player_id"]).sum(), "no player in both squads or twice")
    m = T["matches"]
    pair = m.apply(lambda r: "|".join(sorted([r.team_1_std, r.team_2_std])), axis=1)
    add("same date and teams", "matches", "start_date+teams", len(m),
        pd.DataFrame({"d": m.start_date, "p": pair}).duplicated().sum(),
        "a second file for the same fixture would show here")
    dl = T["deliveries"]
    content = ["batter", "non_striker", "bowler", "runs_batter", "runs_extras", "runs_total",
               "extras_wides", "extras_noballs", "extras_byes", "extras_legbyes"]
    sig = dl.groupby("match_id").apply(lambda g: pd.util.hash_pandas_object(
        g[content], index=False).sum())
    add("identical delivery sequence", "matches", "hash of all deliveries", len(sig),
        sig.duplicated().sum(), "a match file copied under another id would show here")
    same_prev = (dl[content + ["match_id", "innings_no", "over"]]
                 .eq(dl[content + ["match_id", "innings_no", "over"]].shift()).all(axis=1))
    add("same content as previous delivery", "deliveries", "players+runs+extras, same over",
        len(dl), same_prev.sum(),
        "LEGITIMATE: e.g. consecutive dot balls by the same bowler to the same batter; "
        "kept (delivery_seq tells them apart)", kind="informational")
    return pd.DataFrame(rows)


if __name__ == "__main__":
    C.run(main)
