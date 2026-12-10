"""MongoDB connection and collection helpers."""
import math

import numpy as np
import pandas as pd
from pymongo import InsertOne, MongoClient
from pymongo.errors import DuplicateKeyError

from . import config


def _clean(v):
    """Convert numpy/pandas scalars to BSON-safe natives."""
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, np.floating):
        f = float(v)
        return f if math.isfinite(f) else None
    if isinstance(v, np.bool_):
        return bool(v)
    if isinstance(v, pd.Timestamp):
        return v.to_pydatetime()
    if isinstance(v, float) and not math.isfinite(v):
        return None
    return v

_client = None
_db = None


def get_db():
    global _client, _db
    if _db is None:
        _client = MongoClient(config.MONGO_URI, serverSelectionTimeoutMS=5000)
        _db = _client[config.MONGO_DB]
        _ensure_indexes(_db)
    return _db


def _ensure_indexes(db):
    db.matches.create_index("source_match_id", unique=True)
    db.matches.create_index([("season", 1), ("date", 1)])
    db.batting_cards.create_index([("match_id", 1), ("innings", 1), ("player_key", 1)], unique=True)
    db.batting_cards.create_index([("player_key", 1), ("date", 1)])
    db.ball_by_ball.create_index([("match_id", 1), ("innings", 1), ("ball_no"),], unique=True)
    db.predictions.create_index(
        [
            ("match_id", 1),
            ("player_key", 1),
            ("model_name", 1),
            ("experiment", 1),
            ("model_version", 1),
        ],
        unique=True,
    )
    db.predictions.create_index([("match_id", 1), ("created_at", 1)])
    # one evaluation per stored prediction (model_version included so v1 and
    # v2 predictions of the same match are both scored)
    old = "match_id_1_player_key_1_model_name_1_experiment_1"
    if old in db.evaluations.index_information():
        db.evaluations.drop_index(old)
    db.evaluations.create_index(
        [("match_id", 1), ("player_key", 1), ("model_name", 1),
         ("experiment", 1), ("model_version", 1)], unique=True
    )
    db.wagon_shots.create_index([("player_key", 1), ("season", 1)])
    db.wagon_shots.create_index(
        [("match_id", 1), ("innings_id", 1), ("delivery_number", 1)],
        unique=True)
    db.players.create_index("player_key", unique=True)
    db.historical_innings.create_index([("player_key", 1), ("innings_id", 1)], unique=True)


def insert_one(coll, doc):
    """Insert with duplicate-key tolerance. Returns True if inserted."""
    try:
        coll.insert_one(_clean(doc))
        return True
    except DuplicateKeyError:
        return False


def insert_many(coll, docs):
    try:
        coll.insert_many([_clean(d) for d in docs], ordered=False)
        return True
    except Exception:
        # ordered=False raises BulkWriteError on dup keys; tolerate it
        try:
            coll.bulk_write([InsertOne(_clean(d)) for d in docs], ordered=False)
            return True
        except Exception:
            return False


def upsert_one(coll, query, doc, set_on_insert_only=False):
    """Upsert a document."""
    if set_on_insert_only:
        update = {"$setOnInsert": _clean(doc)}
    else:
        update = {"$set": _clean(doc)}
    coll.update_one(_clean(query), update, upsert=True)
