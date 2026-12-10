"""HTTP client for the ILT20 official data feeds.

Feeds verified on 2026-12-02:
  * CompetitionOverall.json                       - season -> compId map
  * Comp/{compId}/fixtures.json                   - fixtures, live scores, results
  * Comp/{compId}/CompSquad.json                  - squad lists per team
  * mi-emirates/feeds/scorecard/{matchId}/*.json  - per-match scorecard feeds
  * c21-match-data/limited/{compId}/{matchId}.json.gz - unified match data

Notes:
  * CloudFront resets TLS handshakes over IPv6 on some networks; we pin
    outbound connections to IPv4.
  * All requests are rate-limited and retried with exponential backoff.
"""
import gzip
import json
import socket
import time

import requests

from . import config

# --- prefer IPv4 (CloudFront IPv6 path resets TLS on this network) ---
_orig_getaddrinfo = socket.getaddrinfo


def _ipv4_preferred(host, port, family=0, type=0, proto=0, flags=0):
    try:
        res = _orig_getaddrinfo(host, port, family, type, proto, flags)
    except Exception:
        raise
    v4 = [r for r in res if r[0] == socket.AF_INET]
    return v4 or res


socket.getaddrinfo = _ipv4_preferred

_session = requests.Session()
_session.headers.update({
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                  "AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/120.0 Safari/537.36",
    "Accept": "application/json, */*",
})

_last_call = [0.0]


def _throttle():
    dt = time.time() - _last_call[0]
    if dt < config.REQUEST_DELAY:
        time.sleep(config.REQUEST_DELAY - dt)
    _last_call[0] = time.time()


def get_json(url, params=None, gz=False):
    """GET JSON with retries, backoff and rate limiting.

    gz=True returns the parsed JSON of a (possibly gzipped) payload.
    Raises RuntimeError after exhausting retries.
    """
    last_err = None
    for attempt in range(config.HTTP_RETRIES):
        try:
            _throttle()
            r = _session.get(url, params=params, timeout=config.HTTP_TIMEOUT)
            if r.status_code == 404:
                return None  # feed not published yet
            if r.status_code == 403:
                # scorecard feeds return 403 until a match starts
                return None
            if r.status_code == 429:
                wait = config.HTTP_BACKOFF * (attempt + 2)
                time.sleep(wait)
                continue
            r.raise_for_status()
            if gz:
                raw = r.content
                if raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
                return json.loads(raw.decode("utf-8"))
            return r.json()
        except (requests.RequestException, ValueError) as e:
            last_err = e
            time.sleep(config.HTTP_BACKOFF * (attempt + 1))
    raise RuntimeError(f"ILT20 feed request failed after retries: {url} ({last_err})")


# ----------------------------------------------------------------------
# Feed wrappers
# ----------------------------------------------------------------------
def competition_overall():
    return get_json(config.ILT20_COMPETITION_API) or []


def fixtures(comp_id=config.SEASON5_COMP_ID):
    return get_json(config.ILT20_COMP_API.format(comp_id=comp_id)) or []


def squad(comp_id=config.SEASON5_COMP_ID):
    data = get_json(config.ILT20_SQUAD_API.format(comp_id=comp_id)) or {}
    return data.get("Player", [])


def match_data(comp_id, match_id):
    """Unified per-match feed (innings cards + ball-by-ball + wagon coords)."""
    url = config.ILT20_MATCH_DATA_API.format(comp_id=comp_id, match_id=match_id)
    return get_json(url, gz=True)


def scorecard_feed(match_id, filename):
    """Legacy scorecard file: scoreboard/fullscorecard/commentary_1/
    commentary_2/wagonwheel/MatchInfoPartnership."""
    url = config.ILT20_SCORECARD_API.format(match_id=match_id, file=filename)
    return get_json(url)
