#!/usr/bin/env python3
"""Loopback JSON feed: what qBittorrent is downloading right now.

Serves GET /torrents.json on 127.0.0.1:8098 so homepage's server-side
customapi proxy can read it (same pattern as /srv/homepage-status/docker.json).

Data source: qBittorrent WebUI API v2 through the `webui` socat proxy on
127.0.0.1:8080. Credentials live in /root/arr-credentials.txt (0600) and are
read on every request, so rotating the password needs no restart.

Poster art comes from Radarr/Sonarr's own lookup endpoints, which carry a TMDB
key — no extra credential to manage. Results are cached on disk per torrent
hash so a 15 s refresh never hammers the APIs.
"""
import http.cookiejar
import json
import os
import re
import time
from difflib import SequenceMatcher
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

QBT = "http://127.0.0.1:8080"
CREDS = "/root/arr-credentials.txt"
RADARR = "http://127.0.0.1:7878"
RADARR_KEY = os.environ.get("RADARR_API_KEY", "")
SONARR = "http://127.0.0.1:8989"
SONARR_KEY = os.environ.get("SONARR_API_KEY", "")
LIDARR = "http://127.0.0.1:8686"
READARR = "http://127.0.0.1:8787"
ARR_CFG = "/srv/stacks/arr/%s/config.xml"
POSTER_CACHE = "/var/lib/homepage-torrents/posters.json"
PORT = 8098
BIND = "127.0.0.1"
CACHE_TTL = 3.0
POSTER_TTL = 6 * 3600

TOP_N = 6
ACTIVE_STATES = {"downloading", "forcedDL", "metaDL", "stalledDL", "checkingDL"}
QUEUED_STATES = {"queuedDL", "allocating", "pausedDL"}

_cache = {"at": 0.0, "body": None}
_posters = {"at": 0.0, "map": None}


# ---------- formatting ----------
def human_speed(bps):
    if bps >= 1e9:
        return "%.1f GB/s" % (bps / 1e9)
    if bps >= 1e6:
        return "%.1f MB/s" % (bps / 1e6)
    if bps >= 1e3:
        return "%.0f KB/s" % (bps / 1e3)
    return "%d B/s" % int(bps)


def human_size(nbytes):
    for unit, div in (("TB", 1e12), ("GB", 1e9), ("MB", 1e6), ("KB", 1e3)):
        if nbytes >= div:
            return "%.1f %s" % (nbytes / div, unit)
    return "%d B" % int(nbytes)


def human_eta(seconds):
    if seconds is None or seconds < 0 or seconds > 604800:
        return ">7d"
    seconds = int(seconds)
    if seconds < 60:
        return "%ds" % seconds
    if seconds < 3600:
        return "%dm" % (seconds // 60)
    if seconds < 86400:
        h, m = divmod(seconds // 60, 60)
        return "%dh %02dm" % (h, m) if h < 10 else "%dh" % h
    d, rem = divmod(seconds, 86400)
    return "%dd %dh" % (d, rem // 3600)


def short_name(name, limit=64):
    name = name.replace("&amp;", "&").replace("&quot;", '"')
    for ext in (".mkv", ".mp4", ".avi", ".srt"):
        if name.lower().endswith(ext):
            name = name[: -len(ext)]
    name = name.replace(".", " ").replace("_", " ")
    while "  " in name:
        name = name.replace("  ", " ")
    name = name.strip()
    if len(name) > limit:
        name = name[: limit - 1].rstrip() + "\u2026"
    return name


# ---------- title parsing for lookups ----------
NOISE = re.compile(
    r"\b(2160p|1080p|720p|480p|uhd|bluray|blu-ray|brrip|bdrip|webrip|web-dl|web|hdtv|remux|"
    r"hevc|x265|x264|h264|h265|10bit|8bit|dv|hdr|hdr10|sdr|atmos|dts|dts-hd|truehd|aac|ac3|"
    r"eac3|ddp|dd|5\.1|7\.1|2\.0|multi|proper|repack|extended|internal|complete|amzn|nf|dsnp|"
    r"max|hmax|itunes|imax|hybrid|upscale)\b",
    re.I,
)
SEASON = re.compile(r"\bS(\d{2})(?:E(\d{2,3}))?\b", re.I)
YEAR = re.compile(r"\b(19\d{2}|20\d{2})\b")


def guess(term):
    """Return (kind, title, year|None) from a torrent name."""
    raw = term.replace(".", " ").replace("_", " ")
    raw = re.sub(r"\[[^\]]*\]", " ", raw)
    raw = re.sub(r"\([^)]*\)", " ", raw)
    m = SEASON.search(raw)
    year = None
    if m:
        head = raw[: m.start()]
        kind = "tv"
    else:
        y = YEAR.search(raw)
        head = raw[: y.start()] if y else raw
        kind = "movie"
        if y:
            year = y.group(1)
    head = NOISE.sub(" ", head)
    head = re.sub(r"\s+", " ", head).strip(" -~")
    # keep at most the first 6 words: long tails are release-group junk
    words = head.split()
    head = " ".join(words[:6]).strip()
    return kind, head, year


# ---------- which arr app asked for a torrent ----------
def arr_apikey(name):
    """Lidarr/Readarr keys are read from their config.xml so a rotation needs no restart."""
    try:
        with open(ARR_CFG % name, "r", encoding="utf-8") as fh:
            m = re.search(r"<ApiKey>([^<]+)</ApiKey>", fh.read())
            return m.group(1) if m else None
    except OSError:
        return None


def app_list():
    return [
        ("Sonarr", SONARR, SONARR_KEY, "v3"),
        ("Radarr", RADARR, RADARR_KEY, "v3"),
        ("Lidarr", LIDARR, arr_apikey("lidarr"), "v1"),
        ("Readarr", READARR, arr_apikey("readarr"), "v1"),
    ]


def app_queues():
    """hash (lowercase) -> app name, merged from every arr queue. Missing/down apps are skipped."""
    out = {}
    for name, base, key, ver in app_list():
        if not key:
            continue
        try:
            data = api_json("%s/api/%s/queue?pageSize=250" % (base, ver), key)
        except (urllib.error.URLError, OSError, ValueError):
            continue
        for rec in data.get("records") or []:
            did = (rec.get("downloadId") or "").strip().lower()
            if did:
                out.setdefault(did, name)
    return out


# ---------- poster cache ----------
def load_posters():
    now = time.time()
    if _posters["map"] is not None and now - _posters["at"] < 60:
        return _posters["map"]
    try:
        with open(POSTER_CACHE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        data = {}
    _posters["map"] = data
    _posters["at"] = now
    return data


def save_posters(data):
    try:
        os.makedirs(os.path.dirname(POSTER_CACHE), exist_ok=True)
        tmp = POSTER_CACHE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh)
        os.replace(tmp, POSTER_CACHE)
    except OSError:
        pass


def api_json(url, key):
    req = urllib.request.Request(url, headers={"X-Api-Key": key})
    with urllib.request.urlopen(req, timeout=6) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def norm_title(text):
    text = (text or "").lower()
    text = re.sub(r"[^a-z0-9 ]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def candidate_score(item, title, year, kind):
    """How well one lookup result matches the torrent name.

    Torrent releases are ambiguous: "Bluey 2018" is a kids' cartoon, but the
    TVDB also holds a 1976 Australian series called Bluey whose cover is a man
    in a hat. Title alone picks the wrong one, so the year has to vote.
    """
    want = norm_title(title)
    got = norm_title(item.get("title") or item.get("name") or "")
    if not want or not got:
        return 0.0
    if got == want:
        score = 1.0
    elif got.startswith(want) or want.startswith(got):
        score = 0.85
    else:
        score = SequenceMatcher(None, want, got).ratio()
    if score < 0.55:
        return 0.0

    have = None
    if kind == "movie":
        have = item.get("year")
    else:
        have = item.get("year") or (str(item.get("firstAired") or "")[:4] or None)
    if year and have:
        try:
            delta = abs(int(have) - int(year))
        except (TypeError, ValueError):
            delta = None
        if delta == 0:
            score += 0.30
        elif delta == 1:
            score += 0.10
        elif delta and delta > 5:
            score -= 0.60
        elif delta:
            score -= 0.20
    return round(score, 3)


def poster_url(item):
    for img in item.get("images") or []:
        if img.get("coverType") in ("poster", "cover") and img.get("remoteUrl"):
            url = img["remoteUrl"]
            # TMDB only serves the documented widths (w92/154/185/342/500/780/original);
            # anything else 404s and leaves an empty tile.
            for size in ("/original/", "/w780/", "/w500/", "/w342/"):
                if size in url:
                    url = url.replace(size, "/w185/")
                    break
            return url
    return None


def best_from(items, title, year, kind, minimum=0.55):
    best, best_score = None, 0.0
    for item in items or []:
        score = candidate_score(item, title, year, kind)
        if score > best_score:
            best, best_score = item, score
    if best is None or best_score < minimum:
        return None
    return poster_url(best)


def music_title(term):
    """Torrent name -> a searchable artist+album string for Lidarr/Readarr lookups."""
    raw = term.replace(".", " ").replace("_", " ")
    raw = re.sub(r"\[[^\]]*\]", " ", raw)
    raw = re.sub(r"\([^)]*\)", " ", raw)
    raw = NOISE.sub(" ", raw)
    raw = re.sub(r"\b(flac|mp3|m4a|m4b|aac|ogg|opus|wav|320kbps|320|v0|lossless|web|vinyl|cd|digital|ebook|audiobook|unabridged|retail|epub|mobi|pdf)\b", " ", raw, flags=re.I)
    raw = re.sub(r"\s+", " ", raw).strip(" -~")
    return " ".join(raw.split()[:6])


def lookup_media(term, app):
    """Music (Lidarr) / books (Readarr) cover lookup. Returns a cover URL or None."""
    if not term or len(term) < 2:
        return None
    q = urllib.parse.quote(term)
    if app == "Lidarr":
        url, key, path = "%s/api/v1/album/lookup?term=%s" % (LIDARR, q), arr_apikey("lidarr"), None
    elif app == "Readarr":
        url, key, path = "%s/api/v1/book/lookup?term=%s" % (READARR, q), arr_apikey("readarr"), None
    else:
        return None
    if not key:
        return None
    try:
        items = api_json(url, key)
    except (urllib.error.URLError, OSError, ValueError):
        return None
    best = None
    for item in items or []:
        url2 = poster_url(item)
        if url2:
            best = url2
            break
    return best


def lookup_poster(term, app=None):
    if app in ("Lidarr", "Readarr"):
        got = lookup_media(music_title(term), app)
        if got:
            return got
        # a wrong guess is common in music names: fall through to the movie/tv paths
    kind, title, year = guess(term)
    if not title or len(title) < 2:
        return None
    movie_q = urllib.parse.quote(title + (" " + year if year else ""))
    tv_q = urllib.parse.quote(title + (" " + year if year else ""))
    if kind == "movie":
        tries = [("%s/api/v3/movie/lookup?term=%s" % (RADARR, movie_q), RADARR_KEY, "movie"),
                 ("%s/api/v3/series/lookup?term=%s" % (SONARR, tv_q), SONARR_KEY, "tv")]
    else:
        tries = [("%s/api/v3/series/lookup?term=%s" % (SONARR, tv_q), SONARR_KEY, "tv"),
                 ("%s/api/v3/movie/lookup?term=%s" % (RADARR, movie_q), RADARR_KEY, "movie")]
    for url, key, kind_hint in tries:
        try:
            got = best_from(api_json(url, key), title, year, kind_hint)
        except (urllib.error.URLError, OSError, ValueError):
            continue
        if got:
            return got
    return None


def poster_for(torrent, app=None):
    h = torrent.get("hash", "")
    name = torrent.get("name", "")
    if not h:
        return None
    cache = load_posters()
    hit = cache.get(h)
    now = time.time()
    # a resolved poster stays cached for hours; a miss retries in minutes, because
    # the first lookup often races the arr apps' own metadata refresh
    ttl = POSTER_TTL if (hit and hit.get("url")) else 300
    if hit and hit.get("app") == app and now - hit.get("at", 0) < ttl:
        return hit.get("url")
    url = lookup_poster(name, app)
    cache[h] = {"url": url, "at": now, "app": app}
    save_posters(cache)
    _posters["map"] = cache
    return url


# ---------- qBittorrent ----------
def read_creds():
    user = password = None
    with open(CREDS, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line.startswith("username:"):
                user = line.split(":", 1)[1].strip()
            elif line.startswith("password:"):
                password = line.split(":", 1)[1].strip()
    if not user or not password:
        raise RuntimeError("no qBittorrent credentials in %s" % CREDS)
    return user, password


def qbt_session():
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    user, password = read_creds()
    body = urllib.parse.urlencode({"username": user, "password": password}).encode()
    with opener.open(QBT + "/api/v2/auth/login", body, timeout=6) as resp:
        status = resp.status
        reply = resp.read().decode("utf-8", "replace").strip()
    if reply.lower().startswith("fails") or status not in (200, 204) or not list(jar):
        raise RuntimeError("qBittorrent login refused (status %s, %r)" % (status, reply))
    return opener


def qbt_json(opener, path):
    with opener.open(QBT + path, timeout=8) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def collect():
    opener = qbt_session()
    torrents = qbt_json(opener, "/api/v2/torrents/info")

    active = [t for t in torrents if t.get("state") in ACTIVE_STATES and t.get("progress", 0) < 1]
    queued = [t for t in torrents if t.get("state") in QUEUED_STATES]
    speed = sum(int(t.get("dlspeed") or 0) for t in active)
    left = sum(int(t.get("amount_left") or 0) for t in active)

    # Closest to completion first: highest progress, then soonest ETA. A torrent
    # at 99% with a slow peer still belongs on top — that is the one he is waiting for.
    def order(t):
        prog = t.get("progress", 0)
        eta = t.get("eta")
        eta = eta if isinstance(eta, int) and 0 <= eta <= 604800 else 9e9
        return (-prog, eta)

    active.sort(key=order)
    queues = app_queues()
    rows = []
    for t in active[:TOP_N]:
        pct = round((t.get("progress") or 0) * 100, 1)
        eta_s = t.get("eta")
        eta_s = eta_s if isinstance(eta_s, int) and eta_s >= 0 else None
        rows.append({
            "hash": t.get("hash", ""),
            "name": short_name(t.get("name", "?")),
            "pct": pct,
            "pct_text": ("%.1f%%" % pct) if pct < 100 else "100%",
            "speed": human_speed(int(t.get("dlspeed") or 0)),
            "eta": human_eta(eta_s),
            "eta_s": eta_s,
            "left": human_size(int(t.get("amount_left") or 0)),
            "state": t.get("state", ""),
            "app": queues.get((t.get("hash") or "").lower(), ""),
            "poster": poster_for(t, queues.get((t.get("hash") or "").lower(), "")),
        })

    overall_eta = human_eta(left / speed) if speed else ">7d"
    return {
        "summary": {
            "downloading": len(active),
            "queued": len(queued),
            "speed": speed,
            "speed_text": human_speed(speed),
            "left": left,
            "left_text": human_size(left),
            "eta": overall_eta,
            "text": "%d downloading \u00b7 %s" % (len(active), human_speed(speed)),
            "line": "%d down \u00b7 %s \u00b7 %s left" % (len(active), human_speed(speed), human_size(left)),
        },
        "torrents": rows,
        "more": max(0, len(active) - len(rows)),
        "updated": time.strftime("%H:%M:%S"),
        "source": "qBittorrent",
    }


def payload():
    now = time.time()
    if _cache["body"] and now - _cache["at"] < CACHE_TTL:
        return _cache["body"]
    try:
        data = collect()
        data["ok"] = True
    except (urllib.error.URLError, OSError, RuntimeError, ValueError) as exc:
        data = {
            "ok": False,
            "error": str(exc)[:160],
            "summary": {"downloading": 0, "queued": 0, "speed": 0, "speed_text": "offline",
                        "left": 0, "left_text": "-", "eta": "-", "text": "qBittorrent unreachable",
                        "line": "qBittorrent unreachable"},
            "torrents": [],
            "more": 0,
            "updated": time.strftime("%H:%M:%S"),
            "source": "qBittorrent",
        }
    _cache["body"] = json.dumps(data).encode()
    _cache["at"] = now
    return _cache["body"]


class Handler(BaseHTTPRequestHandler):
    server_version = "homepage-torrents"

    def do_GET(self):  # noqa: N802
        if self.path.split("?")[0] not in ("/torrents.json", "/"):
            self.send_error(404)
            return
        body = payload()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    os.umask(0o022)
    ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
