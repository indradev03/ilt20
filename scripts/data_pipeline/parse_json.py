"""Steps 3-4: read the Cricsheet match files and write flat CSV tables.

    python scripts/data_pipeline/parse_json.py

Input : data/raw/match_files/<season>/<match_id>.json (checked by check_files.py)
Output: data/working/converted_tables/*.csv

Each JSON file is re-hashed and compared with file_list.csv before it
is read, so a changed or replaced file stops the step.

This step is a faithful conversion: values are copied as they appear in the
JSON. Nothing is cleaned, renamed, filled or derived here (that is
clean.py). A key that is absent in the JSON gives an empty cell; a JSON
`true` is written as True.

Every key is checked against SCHEMA, which lists exactly the keys found in
these match files (Cricsheet JSON format 1.3.0, see
https://cricsheet.org/format/json/). An unknown key stops the step, so no
field can be dropped without notice if a later download adds one.

Tables (one row per ...):
  matches.csv       match (info section and meta)
  officials.csv     official per role (umpires, TV/reserve umpire, referee)
  squads.csv        player listed in a team's match squad (info.players)
  registry.csv      person in the match registry (name -> Cricsheet id)
  innings.csv       innings, including super-over innings
  powerplays.csv    powerplay per innings
  deliveries.csv    delivery (ball-by-ball)
  wickets.csv       wicket on a delivery
  fielders.csv      fielder credited in a wicket
  replacements.csv  player replacement recorded on a delivery
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

import pandas as pd  # noqa: E402

# Keys found in this archive, per JSON object. Values: allowed keys.
SCHEMA = {
    "file": {"meta", "info", "innings"},
    "meta": {"data_version", "created", "revision"},
    "info": {"balls_per_over", "city", "dates", "event", "gender", "match_type", "officials",
             "outcome", "overs", "player_of_match", "players", "registry", "season",
             "team_type", "teams", "toss", "venue"},
    "event": {"name", "match_number", "stage"},
    "officials": {"match_referees", "reserve_umpires", "tv_umpires", "umpires"},
    "outcome": {"winner", "by", "result", "eliminator"},
    "outcome.by": {"runs", "wickets"},
    "toss": {"decision", "winner"},
    "registry": {"people", "venues"},
    "innings": {"team", "overs", "powerplays", "target", "super_over"},
    "target": {"overs", "runs"},
    "powerplay": {"from", "to", "type"},
    "over": {"over", "deliveries"},
    "delivery": {"actual_delivery", "batter", "bowler", "non_striker", "runs", "extras",
                 "wickets", "review", "replacements"},
    "runs": {"batter", "extras", "total", "non_boundary"},
    "extras": {"wides", "noballs", "byes", "legbyes"},
    "wicket": {"player_out", "kind", "fielders"},
    "fielder": {"name", "substitute"},
    "review": {"by", "umpire", "batter", "decision", "umpires_call", "type"},
    "replacements": {"match", "role"},
    "replacement.match": {"in", "out", "team", "reason"},
    "replacement.role": {"in", "out", "reason", "role"},
}
OFFICIAL_ROLES = ("umpires", "tv_umpires", "reserve_umpires", "match_referees")

INT_COLS = ["event_match_number", "outcome_by_runs", "outcome_by_wickets", "target_runs",
            "target_overs", "extras_wides", "extras_noballs", "extras_byes", "extras_legbyes"]


class Unknown(Exception):
    pass


def check(obj, kind, where):
    extra = set(obj) - SCHEMA[kind]
    if extra:
        raise Unknown("%s: unknown key(s) %s in %s" % (where, sorted(extra), kind))


def parse_match(match_id, path, doc, out):
    where = path.name
    check(doc, "file", where)
    meta, info = doc["meta"], doc["info"]
    check(meta, "meta", where)
    check(info, "info", where)
    for k in ("event", "officials", "outcome", "toss", "registry"):
        check(info.get(k, {}), k, where)
    check(info["outcome"].get("by", {}), "outcome.by", where)

    ev, oc, by = info["event"], info["outcome"], info["outcome"].get("by", {})
    people = info["registry"]["people"]
    venue = info["venue"]
    n_deliveries = sum(len(o["deliveries"]) for inn in doc["innings"] for o in inn["overs"])
    out["matches"].append({
        "match_id": match_id, "source_file": C.rel(path),
        "data_version": meta["data_version"], "meta_created": meta["created"],
        "meta_revision": meta["revision"], "season": info["season"],
        "dates": ";".join(info["dates"]), "event_name": ev.get("name"),
        "event_match_number": ev.get("match_number"), "event_stage": ev.get("stage"),
        "gender": info["gender"], "match_type": info["match_type"],
        "team_type": info["team_type"], "balls_per_over": info["balls_per_over"],
        "overs": info["overs"], "city": info.get("city"), "venue": venue,
        "venue_registry_id": info["registry"]["venues"].get(venue),
        "team_1": info["teams"][0], "team_2": info["teams"][1],
        "toss_winner": info["toss"]["winner"], "toss_decision": info["toss"]["decision"],
        "outcome_winner": oc.get("winner"), "outcome_by_runs": by.get("runs"),
        "outcome_by_wickets": by.get("wickets"), "outcome_result": oc.get("result"),
        "outcome_eliminator": oc.get("eliminator"),
        "player_of_match": ";".join(info.get("player_of_match", [])) or None,
        "n_innings": len(doc["innings"]), "n_deliveries": n_deliveries,
    })
    for role in OFFICIAL_ROLES:
        for seq, name in enumerate(info["officials"].get(role, []), 1):
            out["officials"].append({"match_id": match_id, "role": role, "seq": seq,
                                     "name": name, "registry_id": people.get(name)})
    for team, players in info["players"].items():
        for seq, name in enumerate(players, 1):
            out["squads"].append({"match_id": match_id, "team": team, "seq": seq,
                                  "player": name, "registry_id": people.get(name)})
    for name, pid in people.items():
        out["registry"].append({"match_id": match_id, "name": name, "registry_id": pid})

    for inn_no, inn in enumerate(doc["innings"], 1):
        check(inn, "innings", where)
        tgt = inn.get("target", {})
        check(tgt, "target", where)
        out["innings"].append({
            "match_id": match_id, "innings_no": inn_no, "team": inn["team"],
            "super_over": inn.get("super_over"), "target_runs": tgt.get("runs"),
            "target_overs": tgt.get("overs"), "n_overs": len(inn["overs"]),
            "n_deliveries": sum(len(o["deliveries"]) for o in inn["overs"]),
            "n_powerplays": len(inn.get("powerplays", [])),
        })
        for seq, pp in enumerate(inn.get("powerplays", []), 1):
            check(pp, "powerplay", where)
            out["powerplays"].append({"match_id": match_id, "innings_no": inn_no, "seq": seq,
                                      "type": pp["type"], "from_over": pp["from"],
                                      "to_over": pp["to"]})
        dseq = 0
        for ov in inn["overs"]:
            check(ov, "over", where)
            for pos, d in enumerate(ov["deliveries"], 1):
                dseq += 1
                check(d, "delivery", where)
                check(d["runs"], "runs", where)
                ex = d.get("extras", {})
                check(ex, "extras", where)
                rv = d.get("review", {})
                check(rv, "review", where)
                rp = d.get("replacements", {})
                check(rp, "replacements", where)
                key = {"match_id": match_id, "innings_no": inn_no, "delivery_seq": dseq}
                out["deliveries"].append(dict(key, **{
                    "over": ov["over"], "ball_in_over": pos,
                    "actual_delivery": d["actual_delivery"],
                    "batter": d["batter"], "non_striker": d["non_striker"], "bowler": d["bowler"],
                    "runs_batter": d["runs"]["batter"], "runs_extras": d["runs"]["extras"],
                    "runs_total": d["runs"]["total"],
                    "runs_non_boundary": d["runs"].get("non_boundary"),
                    "extras_wides": ex.get("wides"), "extras_noballs": ex.get("noballs"),
                    "extras_byes": ex.get("byes"), "extras_legbyes": ex.get("legbyes"),
                    "n_wickets": len(d.get("wickets", [])),
                    "review_by": rv.get("by"), "review_umpire": rv.get("umpire"),
                    "review_batter": rv.get("batter"), "review_decision": rv.get("decision"),
                    "review_umpires_call": rv.get("umpires_call"), "review_type": rv.get("type"),
                    "n_replacements": sum(len(v) for v in rp.values()),
                }))
                for wseq, w in enumerate(d.get("wickets", []), 1):
                    check(w, "wicket", where)
                    out["wickets"].append(dict(key, **{
                        "wicket_seq": wseq, "player_out": w["player_out"], "kind": w["kind"],
                        "n_fielders": len(w.get("fielders", []))}))
                    for fseq, f in enumerate(w.get("fielders", []), 1):
                        check(f, "fielder", where)
                        out["fielders"].append(dict(key, **{
                            "wicket_seq": wseq, "fielder_seq": fseq, "name": f.get("name"),
                            "substitute": f.get("substitute")}))
                rseq = 0
                for category in ("match", "role"):
                    for r in rp.get(category, []):
                        check(r, "replacement." + category, where)
                        rseq += 1
                        out["replacements"].append(dict(key, **{
                            "seq": rseq, "category": category, "team": r.get("team"),
                            "player_in": r["in"], "player_out": r["out"],
                            "reason": r["reason"], "role": r.get("role")}))


def main():
    C.require(C.FILE_LIST, "check_files.py")
    manifest = C.read_table(C.FILE_LIST)
    files = manifest[manifest.kind == "match"].sort_values("match_id")
    out = {k: [] for k in ("matches", "officials", "squads", "registry", "innings",
                           "powerplays", "deliveries", "wickets", "fielders", "replacements")}
    for r in files.itertuples():
        path = C.ROOT / r.path
        data = path.read_bytes()
        if C.sha256_bytes(data) != r.sha256:
            raise C.PipelineError("%s changed since check_files.py listed it "
                                  "(file_list.csv) - re-run check_files.py" % r.path)
        try:
            parse_match(int(r.match_id), path, json.loads(data.decode("utf-8")), out)
        except Unknown as e:
            raise C.PipelineError("%s. The match file structure differs from the one this "
                                  "parser was built for: add the key to SCHEMA and a "
                                  "column for it." % e)
    print("Parsed %d JSON files (each checked against file_list.csv)" % len(files))
    for name, rows in out.items():
        df = pd.DataFrame(rows)
        for col in INT_COLS:
            if col in df.columns:
                df[col] = df[col].astype("Int64")
        C.write_csv(df, C.CONVERTED / (name + ".csv"))
        print("  %-17s %7d rows  %2d columns" % (name + ".csv", len(df), df.shape[1]))
    print("Output: %s" % C.rel(C.CONVERTED))
    return 0


if __name__ == "__main__":
    C.run(main)
