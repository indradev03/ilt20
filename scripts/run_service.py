"""Run everything: initial data sync + API service + scheduler.

    python scripts/run_service.py

On startup a background thread performs one full sync cycle
(fixtures -> squads -> match data -> evaluations -> expanding retrain ->
pre-match predictions). The HTTP server starts immediately so the
dashboard is usable while the sync runs.
"""
import logging
import os
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import uvicorn

from ilt20 import scheduler


def _initial_sync():
    """One full pipeline cycle, run once in the background."""
    log = logging.getLogger("ilt20.startup")
    try:
        from ilt20 import evaluate, ingest, predict
        log.info("initial sync: fixtures/squads/match-data")
        log.info("%s", ingest.sync_all())
        log.info("evaluations: %s", evaluate.evaluate_all_completed())
        log.info("expanding retrain: %s", predict.retrain_expanding())
        log.info("predictions: %s", predict.predict_all_scheduled())
        log.info("initial sync complete")
    except Exception:
        log.exception("initial sync failed")


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(name)s %(levelname)s %(message)s")
    from ilt20 import config
    scheduler.start()
    # the start-up cycle writes predictions too: only where jobs are enabled
    if config.SCHEDULER_ENABLED:
        threading.Thread(target=_initial_sync, daemon=True).start()
    else:
        logging.getLogger("ilt20.startup").info("scheduler disabled: no sync, read-only API")
    # local default 127.0.0.1:8000; a host such as Render sets HOST=0.0.0.0
    # and assigns PORT
    uvicorn.run("ilt20.service:app", host=os.environ.get("HOST", "127.0.0.1"),
                port=int(os.environ.get("PORT", "8000")), reload=False)
