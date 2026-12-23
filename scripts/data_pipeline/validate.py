"""Steps 7-8: validate the cleaned tables and write the data-quality report.

    python scripts/data_pipeline/validate.py

Input : data/results/clean_tables/*.csv, the parsed tables, the cleaning
        reports and the Cricsheet registers
Output: data/results/reports/
          validation_results.csv   one row per check (PASS / WARN / FAIL)
          validation_details.csv   the records behind every WARN / FAIL
          data_quality_report.md   readable report (coverage, completeness,
                                   missing values, duplicates, cleaning,
                                   validation)
          data_quality_report.json the same figures, machine-readable

Severity
  error    must hold for correct data. Any failure -> FAIL, exit code 1.
  warning  unusual but can be legitimate cricket (e.g. a bowler taking
           consecutive overs, a rain-reduced chase). Listed for review;
           the records are kept.

Checks are grouped: I = pipeline integrity, M = match information,
D = delivery records, P = player names and ids, T = teams and venues,
Q = missing values and duplicates. Nothing is modified here.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

import pandas as pd  # noqa: E402

TABLES = ("matches", "officials", "squads", "registry", "innings", "powerplays",
          "deliveries", "wickets", "fielders", "replacements")
# The six ILT20 franchises (standardised names, rule C6 in clean.py).
FRANCHISES = {"Abu Dhabi Knight Riders", "Desert Vipers", "Dubai Capitals", "Gulf Giants",
              "MI Emirates", "Sharjah Warriorz"}
PLAYOFF_STAGES = {"Qualifier 1", "Eliminator", "Qualifier 2", "Final"}

# Why a warning can be legitimate (shown in the report next to each WARN).
WARNING_NOTES = {
    "M06": "Margins can differ from the raw scores when a target was revised (rain, "
           "DLS) or a batter retired hurt and did not return.",
    "M07": "A reduced target (fewer overs) is set by DLS, not first-innings runs + 1.",
    "M13": "Season 2022/23 has 32 matches in Cricsheet: the season's two abandoned "
           "fixtures (16 and 18 in the official ILT20 fixture list) have no Cricsheet "
           "file, so three teams have fewer league matches.",
    "D06": "An over can have 7 legal balls when the umpire miscounts; that is recorded "
           "as it happened. A short final over ends the innings or the match.",
    "D09": "The Laws forbid consecutive overs; Cricsheet records the overs as bowled.",
    "P02": "One Cricsheet id with two spellings in the source files; the id makes the "
           "identity unambiguous and clean.py gives one display name (rule C8).",
    "P05": "The source spelling is not one of the register's listed names; the id link "
           "is still exact.",
}

RESULTS, DETAILS = [], []


def check(cid, area, desc, severity, checked, bad, note=""):
    bad = bad if isinstance(bad, pd.DataFrame) else pd.DataFrame(bad)
    n = len(bad)
    status = "PASS" if n == 0 else ("FAIL" if severity == "error" else "WARN")
    RESULTS.append({"check_id": cid, "area": area, "description": desc, "severity": severity,
                    "records_checked": int(checked), "failures": n, "status": status,
                    "note": note or (WARNING_NOTES.get(cid, "") if n else "")})
    for rec in bad.head(200).to_dict("records"):
        DETAILS.append({"check_id": cid,
                        "record": json.dumps({k: (None if pd.isna(v) else v) if not isinstance(v, (list, dict)) else v
                                              for k, v in rec.items()}, default=str)})


def load():
    for t in TABLES + ("people",):
        C.require(C.CLEAN / (t + ".csv"), "clean.py")
    T = {t: C.read_table(C.CLEAN / (t + ".csv"), dtype={"actual_delivery": str} if t == "deliveries" else None)
         for t in TABLES + ("people", "venues", "teams")}
    P = {t: C.read_table(C.CONVERTED / (t + ".csv")) for t in TABLES}
    return T, P


def integrity(T, P):
    man = C.read_table(C.FILE_LIST)
    files = man[man.kind == "match"]
    changed = [r.path for r in files.itertuples() if C.sha256_file(C.ROOT / r.path) != r.sha256]
    check("I01", "integrity", "match files unchanged since they were checked (SHA-256)",
          "error", len(files), pd.DataFrame({"path": changed}))
    bad = [{"table": t, "parsed": len(P[t]), "clean": len(T[t])} for t in TABLES if len(P[t]) != len(T[t])]
    check("I02", "integrity", "no record removed between parsing and cleaning", "error",
          len(TABLES), bad)
    m, dl, inn = T["matches"], T["deliveries"], T["innings"]
    n = dl.groupby("match_id").size().reindex(m.match_id).fillna(0).values
    check("I03", "integrity", "deliveries per match equal the count in the JSON", "error",
          len(m), m[n != m.n_deliveries][["match_id", "n_deliveries"]])
    k = inn.groupby("match_id").size().reindex(m.match_id).fillna(0).values
    check("I04", "integrity", "innings per match equal the count in the JSON", "error",
          len(m), m[k != m.n_innings][["match_id", "n_innings"]])


def matches(T):
    m, inn, sq, off, rp = T["matches"], T["innings"], T["squads"], T["officials"], T["replacements"]
    check("M01", "match", "match_id unique", "error", len(m), m[m.match_id.duplicated()][["match_id"]])
    years = m.season.str.split("/").map(lambda p: {int(p[0]), 2000 + int(p[1])})
    bad = m[[int(d[:4]) not in y for d, y in zip(m.start_date, years)]]
    check("M02", "match", "season known; match date falls in the season's years", "error", len(m),
          bad[["match_id", "season", "start_date"]])
    check("M02b", "match", "one-day match (start date = end date)", "warning", len(m),
          m[m.start_date != m.end_date][["match_id", "start_date", "end_date"]])
    bad = m[(m.team_1 == m.team_2) | ~m.team_1_std.isin(FRANCHISES) | ~m.team_2_std.isin(FRANCHISES)]
    check("M03", "match", "two different teams, both ILT20 franchises", "error", len(m),
          bad[["match_id", "team_1", "team_2"]])
    bad = m[~m.toss_decision.isin({"bat", "field"}) |
            ((m.toss_winner != m.team_1) & (m.toss_winner != m.team_2))]
    check("M04", "match", "toss winner is a team in the match; decision bat/field", "error",
          len(m), bad[["match_id", "toss_winner", "toss_decision"]])

    sup = inn[inn.super_over == 1].groupby("match_id").size()
    rows = []
    for r in m.itertuples():
        teams = {r.team_1, r.team_2}
        ok = {"win": r.outcome_winner in teams and pd.isna(r.outcome_result)
                     and (pd.notna(r.outcome_by_runs) != pd.notna(r.outcome_by_wickets)),
              "tie": pd.isna(r.outcome_winner) and r.outcome_eliminator in teams
                     and sup.get(r.match_id, 0) >= 2,
              "no result": pd.isna(r.outcome_winner) and pd.isna(r.outcome_eliminator)
              }.get(r.result_type, False)
        if not ok:
            rows.append({"match_id": r.match_id, "result_type": r.result_type,
                         "winner": r.outcome_winner, "eliminator": r.outcome_eliminator})
    check("M05", "match", "outcome consistent (winner and one margin / tie with super-over "
          "winner / no result)", "error", len(m), rows)

    reg = inn[inn.super_over == 0].set_index(["match_id", "innings_no"])
    rows, checked = [], 0
    for r in m[m.result_type == "win"].itertuples():
        try:
            i1, i2 = reg.loc[(r.match_id, 1)], reg.loc[(r.match_id, 2)]
        except KeyError:
            continue
        checked += 1
        if pd.notna(r.outcome_by_runs):
            ok = r.outcome_winner == i1.team and i1.runs - i2.runs == r.outcome_by_runs
            got = "runs %d - %d" % (i1.runs, i2.runs)
        else:
            ok = r.outcome_winner == i2.team and i2.runs >= i2.target_runs and \
                10 - i2.wickets == r.outcome_by_wickets
            got = "chased %d/%d, target %s" % (i2.runs, i2.wickets, i2.target_runs)
        if not ok:
            rows.append({"match_id": r.match_id, "winner": r.outcome_winner,
                         "by_runs": r.outcome_by_runs, "by_wickets": r.outcome_by_wickets,
                         "scores": got, "target_overs": i2.target_overs})
    check("M06", "match", "winning margin agrees with the innings totals", "warning",
          checked, rows)

    rows, rows_w, checked = [], [], 0
    by = inn.set_index(["match_id", "innings_no"])
    for r in inn[inn.target_runs.notna()].itertuples():
        prev = by.loc[(r.match_id, r.innings_no - 1)]
        checked += 1
        sched = 1 if r.super_over else int(m.set_index("match_id").at[r.match_id, "overs"])
        rec = {"match_id": r.match_id, "innings_no": r.innings_no, "target": r.target_runs,
               "previous_runs": prev.runs, "target_overs": r.target_overs}
        if r.target_runs != prev.runs + 1:
            (rows if r.target_overs == sched else rows_w).append(rec)
    check("M07", "match", "target = previous innings runs + 1 (full overs)", "error", checked, rows)
    check("M07b", "match", "target with reduced overs differs from runs + 1", "warning",
          checked, rows_w, note=WARNING_NOTES["M07"] if rows_w else "")

    potm = m[m.player_of_match_id.notna()]
    members = set(zip(sq.match_id, sq.player_id))
    check("M09", "match", "player of the match is in one of the match squads", "error", len(potm),
          potm[[(a, b) not in members for a, b in zip(potm.match_id, potm.player_of_match_id)]]
          [["match_id", "player_of_match"]])

    size = sq.groupby(["match_id", "team"]).size().rename("players").reset_index()
    imp = rp[rp.reason == "impact_player"].groupby(["match_id", "team"]).size().rename("impact").reset_index()
    size = size.merge(imp, on=["match_id", "team"], how="left").fillna({"impact": 0})
    bad = size[~(((size.players == 11) & (size.impact == 0)) | ((size.players == 12) & (size.impact == 1)))]
    check("M10", "match", "squad of 11, or 12 with exactly one impact-player replacement",
          "error", len(size), bad)

    u = off[off.role == "umpires"].groupby("match_id").size().reindex(m.match_id).fillna(0)
    r_ = off[off.role == "match_referees"].groupby("match_id").size().reindex(m.match_id).fillna(0)
    check("M11", "match", "two on-field umpires and one match referee", "error", len(m),
          m[(u.values != 2) | (r_.values != 1)][["match_id"]])

    rows = []
    for mid, g in inn.groupby("match_id"):
        r = m.set_index("match_id").loc[mid]
        reg_i, so = g[g.super_over == 0], g[g.super_over == 1]
        teams_ok = set(g.team) <= {r.team_1, r.team_2}
        # teams alternate within the regular innings and within the super over
        # (the side batting second usually bats first in the super over)
        alt = all(len(x) < 2 or x.team.iloc[0] != x.team.iloc[1] for x in (reg_i, so))
        n_ok = (len(reg_i) == 2) or (len(reg_i) == 1 and r.result_type == "no result")
        so_ok = (len(so) == 0) or r.result_type == "tie"
        if not (teams_ok and alt and n_ok and so_ok):
            rows.append({"match_id": mid, "innings": len(g), "super_over_innings": len(so),
                         "result_type": r.result_type})
    check("M12", "match", "innings structure (2 innings, teams alternate; super overs only "
          "after a tie; 1 innings only with no result)", "error", len(m), rows)

    rows = []
    for season, g in m.groupby("season"):
        stages = set(g.event_stage.dropna())
        league = g[g.is_playoff == 0]
        per_team = pd.concat([league.team_1_std, league.team_2_std]).value_counts()
        if stages != PLAYOFF_STAGES or per_team.nunique() != 1:
            rows.append({"season": season, "matches": len(g), "playoffs": sorted(stages),
                         "league_matches_per_team": per_team.to_dict()})
    check("M13", "match", "season structure: equal league matches per team; four play-offs",
          "warning", m.season.nunique(), rows)


def deliveries(T):
    dl, sq, inn, wk, fl = T["deliveries"], T["squads"], T["innings"], T["wickets"], T["fielders"]
    k3 = ["match_id", "innings_no", "delivery_seq"]
    check("D01", "delivery", "delivery key unique (match, innings, sequence)", "error", len(dl),
          dl[dl.duplicated(k3)][k3])
    check("D02", "delivery", "total runs = runs off the bat + extras", "error", len(dl),
          dl[dl.runs_total != dl.runs_batter + dl.runs_extras][k3 + ["runs_batter", "runs_extras", "runs_total"]])
    ex = dl.extras_wides + dl.extras_noballs + dl.extras_byes + dl.extras_legbyes
    check("D03", "delivery", "extras = wides + no-balls + byes + leg-byes", "error", len(dl),
          dl[ex != dl.runs_extras][k3 + ["runs_extras"]])
    bad = dl[((dl.extras_wides > 0) & (dl.runs_batter > 0)) |
             ((dl.extras_byes > 0) & (dl.extras_legbyes > 0)) |
             ((dl.extras_wides > 0) & (dl.extras_noballs > 0))]
    check("D04", "delivery", "extras combinations possible (no bat runs off a wide; not byes and "
          "leg-byes; not wide and no-ball)", "error", len(dl), bad[k3])

    rows = []
    for (mid, i), g in dl.groupby(["match_id", "innings_no"]):
        overs = sorted(g.over.unique())
        so = g.is_super_over.iloc[0]
        if overs != list(range(len(overs))) or max(overs) > (0 if so else 19):
            rows.append({"match_id": mid, "innings_no": i, "overs": overs})
    check("D05", "delivery", "overs numbered 0,1,2.. without gaps; at most 20 (super over 1)",
          "error", dl.groupby(["match_id", "innings_no"]).ngroups, rows)

    per_over = dl.groupby(["match_id", "innings_no", "over"]).is_legal_delivery.sum().rename("legal").reset_index()
    last = per_over.groupby(["match_id", "innings_no"]).over.transform("max")
    bad = per_over[(per_over.legal > 6) | ((per_over.legal < 6) & (per_over.over != last))]
    check("D06", "delivery", "six legal balls per over (except the innings' last over)",
          "warning", len(per_over), bad)

    side = {(r.match_id, r.player_id): r.team for r in sq.itertuples()}
    bad = dl[[side.get((m_, b)) != t for m_, b, t in zip(dl.match_id, dl.batter_id, dl.batting_team)] |
             pd.Series([side.get((m_, b)) != t for m_, b, t in zip(dl.match_id, dl.non_striker_id, dl.batting_team)]) |
             pd.Series([side.get((m_, b)) != t for m_, b, t in zip(dl.match_id, dl.bowler_id, dl.bowling_team)])]
    check("D07", "delivery", "batters are in the batting squad, bowler in the bowling squad",
          "error", len(dl), bad[k3 + ["batter", "non_striker", "bowler"]])
    check("D08", "delivery", "striker and non-striker are different players", "error", len(dl),
          dl[dl.batter_id == dl.non_striker_id][k3 + ["batter"]])

    ov = dl.groupby(["match_id", "innings_no", "over"]).agg(bowlers=("bowler_id", "nunique"),
                                                            bowler=("bowler_id", "first"),
                                                            so=("is_super_over", "first")).reset_index()
    ov["prev"] = ov.groupby(["match_id", "innings_no"]).bowler.shift()
    check("D09", "delivery", "no bowler bowls two consecutive overs", "warning", len(ov),
          ov[(ov.bowler == ov.prev)][["match_id", "innings_no", "over", "bowler"]])
    quota = ov[ov.so == 0].groupby(["match_id", "innings_no", "bowler"]).size().rename("overs").reset_index()
    check("D09b", "delivery", "no bowler bowls more than 4 overs in an innings (part overs count)",
          "error", len(quota), quota[quota.overs > 4])

    w = dl.groupby(["match_id", "innings_no"]).agg(dis=("is_dismissal", "sum"),
                                                   so=("is_super_over", "first")).reset_index()
    check("D10", "delivery", "at most 10 dismissals per innings (2 in a super over)", "error",
          len(w), w[w.dis > w.so.map({0: 10, 1: 2})])
    check("D11", "delivery", "player out is the striker or the non-striker", "error", len(wk),
          wk.merge(dl[k3 + ["batter", "non_striker"]], on=k3)
            .query("player_out != batter and player_out != non_striker")[k3 + ["player_out"]])

    rows = []
    for (mid, i), g in dl.groupby(["match_id", "innings_no"]):
        out = {}
        for r in g.itertuples():
            for who in (r.batter_id, r.non_striker_id):
                if who in out and out[who] < r.delivery_seq:
                    rows.append({"match_id": mid, "innings_no": i, "delivery_seq": r.delivery_seq,
                                 "player_id": who, "dismissed_at": out[who]})
            if r.is_dismissal == 1:
                out[r.player_out_id] = r.delivery_seq
    check("D12", "delivery", "a dismissed batter does not bat again in the innings (retired hurt "
          "may return)", "error", len(dl), rows)

    fw = fl.merge(dl[k3 + ["bowling_team"]], on=k3)
    bad = fw[[side.get((m_, f)) != t and s == 0
              for m_, f, t, s in zip(fw.match_id, fw.name_id, fw.bowling_team, fw.substitute)]]
    check("D13", "delivery", "fielders are in the fielding squad, or marked as substitutes",
          "error", len(fl), bad[k3 + ["name", "substitute"]])

    rows = []
    for r in inn.itertuples():
        cap = 6 if r.super_over else 120
        if r.legal_balls > cap:
            rows.append({"match_id": r.match_id, "innings_no": r.innings_no, "legal_balls": r.legal_balls})
    check("D14", "delivery", "at most 120 legal balls per innings (6 in a super over)", "error",
          len(inn), rows)
    rows = []
    tgt = inn[inn.target_runs.notna()].set_index(["match_id", "innings_no"]).target_runs
    for (mid, i), g in dl.groupby(["match_id", "innings_no"]):
        if (mid, i) in tgt.index:
            cum = g.runs_total.cumsum()
            if (cum.iloc[:-1] >= tgt.loc[(mid, i)]).any():
                rows.append({"match_id": mid, "innings_no": i, "target": tgt.loc[(mid, i)]})
    check("D15", "delivery", "a chase ends on the ball that reaches the target", "error",
          len(tgt), rows)


def players(T):
    dl, reg, ppl = T["deliveries"], T["registry"], T["people"]
    cols = [("deliveries", c) for c in ("batter", "non_striker", "bowler", "player_out", "fielder_1")] + \
           [("wickets", "player_out"), ("fielders", "name"), ("squads", "player"),
            ("officials", "name"), ("replacements", "player_in"), ("replacements", "player_out")]
    rows, n = [], 0
    for t, c in cols:
        df = T[t]
        has = df[c].notna()
        n += int(has.sum())
        for v in df.loc[has & df[c + "_id"].isna(), c].unique():
            rows.append({"table": t, "column": c, "name": v})
    check("P01", "player", "every person in the records has a Cricsheet registry id", "error",
          n, rows)
    check("P02", "player", "each registry id has one name across the archive", "warning",
          len(ppl), ppl[ppl.n_names > 1][["registry_id", "names_in_archive", "register_name"]])
    by_name = reg.groupby("name").registry_id.nunique()
    check("P03", "player", "each name maps to one registry id (no two people share a name)",
          "error", len(by_name), by_name[by_name > 1].rename("ids").reset_index())
    check("P04", "player", "every registry id exists in the Cricsheet register (people.csv)",
          "error", len(ppl), ppl[ppl.in_register == 0][["registry_id", "names_in_archive"]])
    alias = C.read_table(C.REGISTER_NAMES, dtype=str)
    known = set(zip(alias.identifier, alias.name)) | set(zip(ppl.registry_id, ppl.register_name)) | \
        set(zip(ppl.registry_id, ppl.register_unique_name))
    pairs = reg.drop_duplicates(["registry_id", "name"])
    check("P05", "player", "source spelling is a name the register lists for that id", "warning",
          len(pairs), pairs[[(i, n) not in known for i, n in zip(pairs.registry_id, pairs.name)]]
          [["registry_id", "name"]])
    sq = T["squads"]
    check("P06", "player", "a player is in only one squad per match", "error", len(sq),
          sq[sq.duplicated(["match_id", "player_id"], keep=False)][["match_id", "team", "player"]])
    sm = sq.merge(T["matches"][["match_id", "season"]], on="match_id")
    multi = sm.groupby(["season", "player_id"]).team_std.nunique()
    check("P07", "player", "a player plays for one franchise within a season", "warning",
          len(multi), multi[multi > 1].rename("teams").reset_index())


def teams_venues(T):
    m, teams, venues = T["matches"], T["teams"], T["venues"]
    check("T01", "team", "standardised team names are exactly the six franchises", "error",
          len(teams), [] if set(teams.team_std) == FRANCHISES else
          [{"found": sorted(set(teams.team_std))}])
    seasons = m.groupby("season").apply(lambda g: set(g.team_1) | set(g.team_2))
    bad = [{"season": s, "teams": sorted(t)} for s, t in seasons.items()
           if {"Sharjah Warriors", "Sharjah Warriorz"} <= t]
    check("T02", "team", "a franchise's two names never appear in the same season", "error",
          len(seasons), bad)
    rows = []
    for col_a, col_b in (("venue", "venue_registry_id"), ("venue_registry_id", "venue"),
                         ("venue", "city")):
        g = m.groupby(col_a)[col_b].nunique()
        rows += [{"key": col_a, "value": k, col_b + "_values": v} for k, v in g[g > 1].items()]
    check("T03", "venue", "venue name, registry id and city correspond one-to-one", "error",
          len(venues), rows)


def quality():
    miss = C.read_table(C.REPORTS / "missing_values.csv")
    dups = C.read_table(C.REPORTS / "duplicate_checks.csv")
    check("Q01", "quality", "every empty cell has a documented reason", "error", len(miss),
          miss[miss.category == "UNCLASSIFIED"][["table", "column", "category_rows"]])
    integ = dups[dups.kind == "integrity"]
    check("Q02", "quality", "no duplicate records (keys, whole rows, match files)", "error",
          len(integ), integ[integ.duplicates > 0][["check", "table", "duplicates"]])
    return miss, dups


# ---------------------------------------------------------------------------
def coverage(T):
    m, dl, inn = T["matches"], T["deliveries"], T["innings"]
    rows = []
    for season, g in m.groupby("season"):
        d = dl[dl.season == season]
        rows.append({
            "season": season, "season_no": int(g.season_no.iloc[0]), "matches": len(g),
            "results": "%d won, %d tied, %d no result" % ((g.result_type == "win").sum(),
                                                         (g.result_type == "tie").sum(),
                                                         (g.result_type == "no result").sum()),
            "first": g.start_date.min(), "last": g.start_date.max(),
            "innings": int(inn.match_id.isin(g.match_id).sum()),
            "deliveries": len(d), "legal_deliveries": int(d.is_legal_delivery.sum()),
            "runs": int(d.runs_total.sum()), "dismissals": int(d.is_dismissal.sum()),
            "batters": d.batter_id.nunique(), "bowlers": d.bowler_id.nunique()})
    df = pd.DataFrame(rows)
    tot = {"season": "all", "season_no": "", "matches": len(m),
           "results": "%d won, %d tied, %d no result" % ((m.result_type == "win").sum(),
                                                        (m.result_type == "tie").sum(),
                                                        (m.result_type == "no result").sum()),
           "first": m.start_date.min(), "last": m.start_date.max(), "innings": len(inn),
           "deliveries": len(dl), "legal_deliveries": int(dl.is_legal_delivery.sum()),
           "runs": int(dl.runs_total.sum()), "dismissals": int(dl.is_dismissal.sum()),
           "batters": dl.batter_id.nunique(), "bowlers": dl.bowler_id.nunique()}
    return pd.concat([df, pd.DataFrame([tot])], ignore_index=True)


def md_table(df):
    cols = list(df.columns)
    out = ["| " + " | ".join(cols) + " |", "|" + "---|" * len(cols)]
    for r in df.itertuples(index=False):
        out.append("| " + " | ".join("" if pd.isna(v) else str(v).replace("|", "/") for v in r) + " |")
    return "\n".join(out)


def report(T, P, miss, dups, cov, res):
    man = C.read_table(C.FILE_LIST)
    regs = man[man.kind.isin(["licence", "register"])]
    log = C.read_table(C.REPORTS / "cleaning_log.csv")
    n_fail = int((res.status == "FAIL").sum())
    n_warn = int((res.status == "WARN").sum())
    complete = []
    for t in TABLES + ("people",):
        df = T[t]
        complete.append({"table": t, "rows": len(df), "columns": df.shape[1],
                         "complete_columns": int((df.notna().all()).sum()),
                         "columns_with_empty_cells": int((df.isna().any()).sum()),
                         "empty_cells": int(df.isna().sum().sum())})
    nr = miss[miss.category == "not recorded by source"]
    L = []
    L.append("# Cricsheet ILT20 data - data quality report\n")
    L.append("Generated by `scripts/data_pipeline/validate.py`. Source: the Cricsheet "
             "ILT20 match files (https://cricsheet.org, ODC-BY 1.0), used in this project as the "
             "independent verification source for the historical ball-by-ball data. The "
             "pipeline steps and rules are described in docs/data.md, Data pipeline.\n")
    L.append("**Result: %s** - %d checks, %d passed, %d warnings (reviewed, records kept), "
             "%d failures.\n" % ("PASS" if n_fail == 0 else "FAIL", len(res),
                                  int((res.status == "PASS").sum()), n_warn, n_fail))
    L.append("## 1. Inputs\n")
    L.append("| file | SHA-256 |\n|---|---|")
    for r in regs.itertuples():
        L.append("| `%s` | `%s` |" % (r.path, r.sha256))
    L.append("\nMatch files: %d Seasons 1-4 files in `data/raw/match_files/` (Cricsheet JSON %s). "
             "Every file matches `data/raw/SHA256SUMS` and was re-hashed before use (check I01).\n"
             % ((man.kind == "match").sum(), ", ".join(sorted(man.data_version.dropna().unique()))))
    L.append("## 2. Coverage\n")
    L.append(md_table(cov) + "\n")
    L.append("The pipeline covers Seasons 1-4 (2022/23-2025/26), the seasons held by the "
             "existing CSV files.\n")
    L.append("## 3. Tables and completeness\n")
    L.append(md_table(pd.DataFrame(complete)) + "\n")
    L.append("Clean tables keep every parsed row (check I02). Source columns are kept; "
             "standardised values are in added `_std` / `_id` columns.\n")
    L.append("## 4. Missing values\n")
    cat = miss.groupby("category").agg(columns=("column", "size"), cells=("category_rows", "sum")).reset_index()
    L.append(md_table(cat) + "\n")
    L.append("- **not applicable**: the field does not apply to the record (no wicket on the "
             "delivery, no review, league match without a stage). Kept empty.\n"
             "- **structural zero**: Cricsheet leaves out extras and true/false keys whose "
             "value is zero or false; filled with 0 (rules C2, C3).\n"
             "- **not recorded by source**: the value applies but Cricsheet does not give it. "
             "Kept empty, never imputed:\n")
    for r in nr.itertuples():
        L.append("  - `%s.%s`: %d rows - %s" % (r.table, r.column, r.category_rows, r.explanation))
    L.append("\nFull list: `reports/missing_values.csv`.\n")
    L.append("## 5. Duplicates\n")
    integ = dups[dups.kind == "integrity"]
    L.append("%d integrity checks (primary keys, whole-row copies, the same fixture twice, a "
             "match file copied under another id, a player in both squads): **%d duplicates**. "
             "No record was removed.\n" % (len(integ), int(integ.duplicates.sum())))
    for r in dups[dups.kind == "informational"].itertuples():
        L.append("Informational: %d deliveries have the same players, runs and extras as the "
                 "delivery before them in the same over. %s\n" % (r.duplicates, r.note))
    L.append("## 6. Cleaning and standardisation\n")
    act = log[(log.rows_affected > 0) | (log.rule == "C1")]
    L.append(md_table(act[["rule", "table", "column", "rows_affected", "action", "reason"]]) + "\n")
    L.append("Every table: rows removed 0. Full log: `reports/cleaning_log.csv`.\n")
    L.append("## 7. Validation\n")
    L.append(md_table(res[["check_id", "area", "description", "severity", "records_checked",
                           "failures", "status"]]) + "\n")
    w = res[res.status != "PASS"]
    if len(w):
        L.append("### Warnings and failures\n")
        det = C.read_table(C.REPORTS / "validation_details.csv")
        for r in w.itertuples():
            L.append("**%s %s** (%s, %d records). %s\n" % (r.check_id, r.description, r.status,
                                                           r.failures, r.note))
            for rec in det[det.check_id == r.check_id].record.head(8):
                L.append("- `%s`" % rec)
            L.append("")
    L.append("## 8. Known characteristics of the source (kept as recorded)\n")
    ties = T["matches"][T["matches"].result_type == "tie"]
    nores = T["matches"][T["matches"].result_type == "no result"]
    so = (T["deliveries"].is_super_over == 1).sum()
    L.append("- Ties decided by a super over: %s (super-over deliveries: %d, `is_super_over` = 1)."
             % (", ".join(str(x) for x in ties.match_id), so))
    L.append("- No result: %s (one innings, no player of the match)."
             % ", ".join(str(x) for x in nores.match_id))
    L.append("- Sharjah franchise: \"Sharjah Warriors\" in 2022/23-2023/24, \"Sharjah Warriorz\" "
             "in 2024/25-2025/26 (`*_std` columns use the later name).")
    L.append("- Abu Dhabi ground: Cricsheet \"Sheikh Zayed Stadium, Abu Dhabi\"; `venue_std` "
             "\"Zayed Cricket Stadium, Abu Dhabi\" (its current name).")
    L.append("- Squads of 12 from 2023/24: impact-player replacements (check M10).")
    rh = (T["deliveries"].wicket_kind == "retired hurt").sum()
    L.append("- Retired hurt: %d; recorded as wickets by Cricsheet but not dismissals "
             "(`is_dismissal` = 0)." % rh)
    L.append("- Phase follows the existing CSVs: overs 1-6 powerplay, 7-16 middle, 17-20 death.")
    return "\n".join(L) + "\n"


def main():
    T, P = load()
    integrity(T, P)
    matches(T)
    deliveries(T)
    players(T)
    teams_venues(T)
    miss, dups = quality()
    res = pd.DataFrame(RESULTS)
    C.write_csv(res, C.REPORTS / "validation_results.csv")
    C.write_csv(pd.DataFrame(DETAILS, columns=["check_id", "record"]), C.REPORTS / "validation_details.csv")
    cov = coverage(T)
    C.write_text(report(T, P, miss, dups, cov, res), C.REPORTS / "data_quality_report.md")
    C.write_json({"checks": RESULTS, "coverage": cov.to_dict("records"),
                  "missing_by_category": miss.groupby("category").category_rows.sum().to_dict()},
                 C.REPORTS / "data_quality_report.json")
    for r in RESULTS:
        print("  %-5s %-4s %-8s %s%s" % (r["check_id"], r["status"], r["severity"], r["description"],
                                          "  (%d)" % r["failures"] if r["failures"] else ""))
    n_fail = sum(r["status"] == "FAIL" for r in RESULTS)
    n_warn = sum(r["status"] == "WARN" for r in RESULTS)
    print("Validation: %d checks, %d warnings, %d failures -> %s"
          % (len(RESULTS), n_warn, n_fail, C.rel(C.REPORTS / "data_quality_report.md")))
    return 1 if n_fail else 0


if __name__ == "__main__":
    C.run(main)
