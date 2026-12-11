"""Background scheduler for automatic Season-5 data collection.

Jobs (all idempotent, all safe to run repeatedly):
  * sync_all        - fixtures + squads + match data for live/completed
  * predict_all     - rolling prediction of the NEXT fixture only (see
                      predict.due_for_prediction): once every earlier
                      match has its final scorecard ingested
  * post_match      - for each newly completed match: evaluate ->
                      expanding-window retrain -> predict the next fixture
                      (so completing match N triggers match N+1)
"""
import logging

from apscheduler.schedulers.background import BackgroundScheduler

from . import config, evaluate, ingest, predict

log = logging.getLogger("ilt20.scheduler")
_scheduler = None


def _job_sync():
    try:
        log.info("sync_all: %s", ingest.sync_all())
    except Exception:
        log.exception("sync_all failed")


def _job_predict():
    try:
        log.info("predict_all: %s", predict.predict_all_scheduled())
    except Exception:
        log.exception("predict_all failed")


def _job_post_match():
    try:
        res = evaluate.evaluate_all_completed()
        from . import bands
        nb = bands.evaluate_all()
        if nb:
            log.info("band forecasts scored: %s", nb)
        if res:
            log.info("evaluate_all_completed: %s", res)
        retrain = predict.retrain_expanding()
        if retrain.get("status") == "trained":
            log.info("expanding retrain: %s", retrain)
        nxt = predict.predict_all_scheduled()
        if nxt:
            log.info("next-match predictions: %s", nxt)
    except Exception:
        log.exception("post_match pipeline failed")


def start():
    global _scheduler
    if _scheduler is not None or not config.SCHEDULER_ENABLED:
        return
    _scheduler = BackgroundScheduler(daemon=True)
    _scheduler.add_job(_job_sync, "interval",
                       minutes=config.FIXTURES_POLL_MINUTES, id="sync")
    _scheduler.add_job(_job_predict, "interval",
                       minutes=config.FIXTURES_POLL_MINUTES, id="predict")
    _scheduler.add_job(_job_post_match, "interval",
                       minutes=config.MATCH_SYNC_MINUTES, id="post_match")
    _scheduler.start()
    log.info("scheduler started")


def stop():
    global _scheduler
    if _scheduler:
        _scheduler.shutdown(wait=False)
        _scheduler = None
