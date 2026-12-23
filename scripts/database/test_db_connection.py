"""Check the MongoDB connection the app uses (local or Atlas).

    python scripts/database/test_db_connection.py            # ping + collections + write test
    python scripts/database/test_db_connection.py --no-write # read-only

Reads MONGO_URI / MONGO_DB exactly as the app does (environment, then
.env via ilt20.config) and connects through ilt20.db.get_db(), the same
code path as the service. The password is never printed.

Checks: ping, the app's collections and document counts,
and (unless --no-write) that the database user can insert, read and delete
a document in a temporary collection, which is dropped afterwards.
Exit code 0 = all checks passed.
"""
import argparse
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))   # project root

from ilt20 import config  # noqa: E402  (loads .env)

EXPECTED = ["matches", "players", "batting_cards", "historical_innings", "ball_by_ball",
            "wagon_shots", "predictions", "evaluations", "model_registry"]
PLACEHOLDERS = ("USERNAME", "PASSWORD", "YOUR_CLUSTER")


def masked(uri):
    """URI with the password replaced, safe to print."""
    return re.sub(r"(//[^:/@]+:)[^@]*@", r"\1****@", uri)


def scrub(text):
    """Remove the password from an error message, should a driver echo it."""
    m = re.search(r"//[^:/@]+:([^@]*)@", config.MONGO_URI)
    return text.replace(m.group(1), "****") if m and m.group(1) else text


def main():
    ap = argparse.ArgumentParser(description="Test the MongoDB connection")
    ap.add_argument("--no-write", action="store_true", help="skip the write test")
    args = ap.parse_args()

    uri = config.MONGO_URI
    print(f"MONGO_URI : {masked(uri)}")
    print(f"MONGO_DB  : {config.MONGO_DB}")
    if any(p in uri for p in PLACEHOLDERS):
        sys.exit("FAIL: MONGO_URI still has placeholder values - put your Atlas "
                 "username, password and cluster host in .env")

    try:
        from ilt20 import db
        t = time.time()
        database = db.get_db()                     # same connection as the app
        database.command("ping")
        print(f"ping      : ok ({(time.time() - t) * 1000:.0f} ms)")

        names = set(database.list_collection_names())
        print("collections:")
        for name in sorted(names | set(EXPECTED)):
            n = database[name].estimated_document_count() if name in names else None
            print(f"  {name:20s} {'missing (empty database?)' if n is None else n}")

        if not args.no_write:
            tmp = database["_connection_test"]
            doc_id = tmp.insert_one({"check": "write", "at": time.time()}).inserted_id
            assert tmp.find_one({"_id": doc_id}) is not None
            tmp.delete_one({"_id": doc_id})
            tmp.drop()
            print("write test: ok (insert/read/delete)")
    except Exception as exc:
        msg = scrub(f"{type(exc).__name__}: {exc}")[:600]
        print(f"FAIL: {msg}")
        hint = msg.lower()
        if "auth" in hint:
            print("hint: check the database user's name/password in MONGO_URI "
                  "(URL-encode special characters such as @ : / ? #)")
        elif "timed out" in hint or "serverselection" in hint:
            print("hint: Atlas -> Network Access must allow this machine's IP "
                  "(or 0.0.0.0/0); also check the cluster is not paused")
        elif "certificate" in hint or "ssl" in hint:
            print("hint: TLS certificate problem; try: pip install --upgrade certifi")
        elif "dns" in hint or "srv" in hint or "nxdomain" in hint:
            print("hint: the cluster host in MONGO_URI is wrong, or DNS blocks SRV lookups")
        sys.exit(1)
    print("all checks passed")


if __name__ == "__main__":
    main()
