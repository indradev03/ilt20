"""One-shot Season-5 sync + prediction generation (no server needed).

    python scripts/app/sync_and_predict.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))   # project root

from ilt20 import evaluate, ingest, predict

if __name__ == "__main__":
    print("== fixtures ==")
    print(json.dumps(ingest.sync_fixtures(), indent=1))
    print("== squads ==")
    print(json.dumps(ingest.sync_squads(), indent=1))
    print("== match data ==")
    print(json.dumps(ingest.sync_all()["matches_ingested"], indent=1, default=str))
    print("== evaluate completed ==")
    print(json.dumps(evaluate.evaluate_all_completed(), indent=1, default=str))
    print("== expanding retrain ==")
    print(json.dumps(predict.retrain_expanding(), indent=1, default=str))
    print("== predictions for scheduled matches ==")
    print(json.dumps(predict.predict_all_scheduled(), indent=1, default=str))
