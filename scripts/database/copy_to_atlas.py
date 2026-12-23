"""Copy the local MongoDB database to MongoDB Atlas (one-off migration).

    python scripts/database/copy_to_atlas.py "mongodb+srv://USER:PASS@cluster.xxxx.mongodb.net/"
    python scripts/database/copy_to_atlas.py "<atlas uri>" --replace   # overwrite a non-empty target

Source: local MongoDB (mongodb://localhost:27017, database ilt20), or
--source-uri / --source-db. Never MONGO_URI: once .env points at Atlas
that would be the target itself.
Every collection is copied document for document (same _id values); the
app's indexes, including the unique insert-once index on predictions, are
then created on the target by ilt20.db. The source is only read.

Without --replace the copy stops if the target already holds data, so a
second run can never mix two copies.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))   # project root

from pymongo import MongoClient  # noqa: E402

from ilt20 import config  # noqa: E402

BATCH = 1000


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("target_uri", help="Atlas connection string")
    ap.add_argument("--db", default=config.MONGO_DB, help="target database name")
    ap.add_argument("--source-uri", default="mongodb://localhost:27017")
    ap.add_argument("--source-db", default="ilt20")
    ap.add_argument("--replace", action="store_true",
                    help="drop target collections before copying")
    args = ap.parse_args()

    if args.source_uri.rstrip("/") == args.target_uri.rstrip("/") and args.source_db == args.db:
        sys.exit("source and target are the same database")
    src = MongoClient(args.source_uri, serverSelectionTimeoutMS=5000)[args.source_db]
    dst_client = MongoClient(args.target_uri, serverSelectionTimeoutMS=15000)
    dst_client.admin.command("ping")
    dst = dst_client[args.db]

    names = sorted(src.list_collection_names())
    existing = [n for n in names if dst[n].estimated_document_count()]
    if existing and not args.replace:
        sys.exit(f"target already holds data in {existing}; re-run with --replace to overwrite")

    for name in names:
        if args.replace:
            dst[name].drop()
        batch, n = [], 0
        for doc in src[name].find():
            batch.append(doc)
            if len(batch) >= BATCH:
                dst[name].insert_many(batch, ordered=False)
                n += len(batch)
                batch = []
        if batch:
            dst[name].insert_many(batch, ordered=False)
            n += len(batch)
        total = src[name].count_documents({})
        status = "ok" if dst[name].count_documents({}) == total else "MISMATCH"
        print(f"{name:20s} {n:7d} / {total:7d}  {status}")

    # create the app's indexes on the target
    config.MONGO_URI, config.MONGO_DB = args.target_uri, args.db
    from ilt20 import db
    db.get_db()
    print("indexes created; copy complete")


if __name__ == "__main__":
    main()
