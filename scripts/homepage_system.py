#!/usr/bin/env python3
"""Loopback JSON feed: the whole Powerhouse at a glance.

Serves GET /system.json on 127.0.0.1:8097 for homepage's server-side customapi
proxy. Complements the glances widget (which only knows the Proxmox host):

  pve     — host CPU / RAM / root disk / temperature / uptime / load
  guests  — every VM and container, running or stopped, with its memory
  nas     — pool usage read over the NFS mount, plus CPU/RAM when a TrueNAS
            API key is present in /root/truenas-api.key (optional)

Nothing here is destructive: /proc, /sys and `df` only.
"""
import json
import os
import subprocess
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8097
BIND = "127.0.0.1"
CACHE_TTL = 5.0
NAS_MOUNT = "/mnt/nas-media"
NAS_API = "http://10.0.1.23/api/v2.0"
NAS_KEY_FILE = "/root/truenas-api.key"

_cache = {"at": 0.0, "body": None}
_cpu = {"prev": None, "last": None}
_cache_lock = threading.Lock()
_cpu_lock = threading.Lock()
# The NAS block makes 8 TrueNAS REST calls; every one of them bumps the NAS's own
# "deprecated REST API was used N times" warning counter. Cache it longer than the
# host numbers (45 s) so a 30 s dashboard poll does not double the call rate.
NAS_TTL = 45.0
_nas = {"at": 0.0, "data": None}
_nas_lock = threading.Lock()


def human_size(n):
    for unit, div in (("TB", 1e12), ("GB", 1e9), ("MB", 1e6), ("KB", 1e3)):
        if n >= div:
            return "%.1f %s" % (n / div, unit)
    return "%d B" % int(n)


def human_uptime(seconds):
    seconds = int(seconds)
    d, rem = divmod(seconds, 86400)
    h = rem // 3600
    if d:
        return "%dd %dh" % (d, h)
    return "%dh %02dm" % (h, (rem % 3600) // 60)


# ---------- host ----------
def cpu_percent():
    """CPU busy % since the previous call.

    The feed is served by a ThreadingHTTPServer: two requests arriving in the
    same tick used to read identical /proc/stat counters, get d_total == 0 and
    return None — the dashboard showed "CPU ?" for a poll. Serialize the read
    and fall back to the last good value instead of inventing a gap.
    """
    with _cpu_lock:
        with open("/proc/stat", "r", encoding="utf-8") as fh:
            fields = [int(x) for x in fh.readline().split()[1:]]
        idle = fields[3] + fields[4]
        total = sum(fields)
        prev = _cpu["prev"]
        _cpu["prev"] = (idle, total)
        if not prev:
            return _cpu["last"]
        d_idle = idle - prev[0]
        d_total = total - prev[1]
        if d_total <= 0:
            return _cpu["last"]
        value = round(100.0 * (d_total - d_idle) / d_total, 1)
        _cpu["last"] = value
        return value


def meminfo():
    vals = {}
    with open("/proc/meminfo", "r", encoding="utf-8") as fh:
        for line in fh:
            key, _, rest = line.partition(":")
            vals[key] = int(rest.strip().split()[0]) * 1024
    total = vals.get("MemTotal", 0)
    avail = vals.get("MemAvailable", 0)
    used = total - avail
    return total, used


def temp_c():
    for path in ("/sys/class/thermal/thermal_zone0/temp",):
        try:
            with open(path, "r", encoding="utf-8") as fh:
                return round(int(fh.read().strip()) / 1000.0, 1)
        except (OSError, ValueError):
            continue
    try:
        out = subprocess.run(["sensors", "-j"], capture_output=True, text=True, timeout=4).stdout
        data = json.loads(out)
        for chip in data.values():
            for key, val in chip.items():
                if "Package" in key and isinstance(val, dict) and "temp1_input" in val:
                    return round(float(val["temp1_input"]), 1)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None



def storage():
    """Physical storage, not just the pve-root LV.

    df("/") reports 45 GB because PVE carves the 119 GB NVMe into pve-root +
    pve-data (LVM-thin, where disk images live). The honest headline is LVM
    allocatable capacity plus any pool sitting outside LVM.
    """
    parts = []
    try:
        pvs_out = subprocess.run(["pvs", "--reportformat", "json", "--units", "b", "--nosuffix"],
                                 capture_output=True, text=True, timeout=6).stdout
        for pv in json.loads(pvs_out).get("report", [{}])[0].get("pv", []):
            parts.append({"name": pv.get("pv_name", "?"), "vg": pv.get("vg_name", ""),
                          "total": int(float(pv.get("pv_size", 0))), "free": int(float(pv.get("pv_free", 0)))})
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        pass
    try:
        zout = subprocess.run(["zpool", "list", "-Hp", "-o", "name,size,alloc,free"],
                              capture_output=True, text=True, timeout=6).stdout
        for line in zout.strip().splitlines():
            f = line.split("\t")
            if len(f) < 4:
                continue
            parts.append({"name": "zpool " + f[0], "vg": "zfs", "total": int(f[1]), "free": int(f[3])})
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    if not parts:
        return df("/")
    total = sum(p["total"] for p in parts)
    free = sum(p["free"] for p in parts)
    used = total - free
    root = df("/") or {}
    return {
        "total": total, "free": free, "used": used,
        "pct": round(100.0 * used / total, 1) if total else 0.0,
        "root_total": root.get("total"), "root_used": root.get("used"), "root_pct": root.get("pct"),
        "parts_text": " + ".join(p["name"].replace("/dev/", "") for p in parts),
        "count": len(parts),
    }


def df(path):
    try:
        st = os.statvfs(path)
    except OSError:
        return None
    total = st.f_blocks * st.f_frsize
    free = st.f_bavail * st.f_frsize
    used = total - free
    return {"total": total, "used": used, "free": free,
            "pct": round(100.0 * used / total, 1) if total else 0.0}


def uptime_seconds():
    with open("/proc/uptime", "r", encoding="utf-8") as fh:
        return float(fh.read().split()[0])


def guests():
    """VM and container inventory, straight from the hypervisor (one call, all types)."""
    try:
        out = subprocess.run(["pvesh", "get", "/cluster/resources", "--output-format", "json"],
                             capture_output=True, text=True, timeout=8).stdout
        rows = json.loads(out)
    except (OSError, ValueError, subprocess.SubprocessError):
        return []
    out = []
    for r in rows:
        if r.get("type") not in ("qemu", "lxc"):
            continue
        out.append({
            "id": str(r.get("vmid")),
            "name": r.get("name") or str(r.get("vmid")),
            "kind": "vm" if r.get("type") == "qemu" else "ct",
            "running": r.get("status") == "running",
            "mem": int(r.get("mem") or 0),
            "maxmem": int(r.get("maxmem") or 0),
            "cpu": round(100.0 * float(r.get("cpu") or 0), 1),
        })
    out.sort(key=lambda g: (not g["running"], g["kind"], g["id"]))
    return out


# ---------- nas ----------
# ---------- nas ----------
# The NAS numbers are produced ON the NAS by /root/bin/nas_stats.py (cron, every minute,
# through midclt — the local middleware socket) and written to tank/appdata/homepage/
# nas.json, which pve sees through its mount of tank/appdata. Nothing here calls the
# NAS REST API any more: /api/v2.0 is deprecated (removed in 26.04) and every REST auth
# bumped the NAS warning "deprecated REST API was used to authenticate N times in the
# last 24 hours" — this poller was the only consumer producing it.
NAS_STATS_FILE = "/mnt/nas-staging/homepage/nas.json"


def nas_block():
    data = {"mount": NAS_MOUNT, "online": False}
    pool = df(NAS_MOUNT)
    if pool:
        data.update({
            "online": True,
            "used": pool["used"], "total": pool["total"], "free": pool["free"], "pct": pool["pct"],
            "used_text": human_size(pool["used"]),
            "total_text": human_size(pool["total"]),
            "free_text": human_size(pool["free"]),
            "line": "%s / %s (%s free)" % (human_size(pool["used"]), human_size(pool["total"]),
                                           human_size(pool["free"])),
        })
    try:
        st = os.stat(NAS_STATS_FILE)
        with open(NAS_STATS_FILE, "r", encoding="utf-8") as fh:
            block = json.load(fh)
    except (OSError, ValueError):
        data["api"] = False
        data["api_hint"] = "NAS stats file missing (nas_stats.py cron on the NAS)"
        return data
    age = time.time() - st.st_mtime
    if block.get("online") is False or age > 600:
        data["api"] = False
        data["api_error"] = block.get("error") or ("stats file stale (%d s old)" % age)
        return data
    data["api"] = True
    data["age"] = int(age)
    for k, v in block.items():
        if k in ("used", "total", "free", "pct", "used_text", "total_text", "free_text", "line", "mount"):
            continue
        data[k] = v
    return data


def docker_summary():
    """Container counts already computed by homepage_docker_status.py (30 min timer)."""
    try:
        with open("/srv/homepage-status/docker.json", "r", encoding="utf-8") as fh:
            d = json.load(fh)
        summary = d.get("summary") or {}
        return {
            "running": summary.get("running", 0),
            "updates": summary.get("updates", 0),
            "updates_text": summary.get("updates_text", ""),
            "line": "%s running \u00b7 %s" % (summary.get("running", 0), summary.get("updates_text", "")),
        }
    except (OSError, ValueError):
        return None


def collect():
    total, used = meminfo()
    cpu = cpu_percent()
    root = storage()
    gs = guests()
    running = [g for g in gs if g["running"]]
    guest_mem = sum(g["mem"] for g in running)

    data = {
        "ok": True,
        "pve": {
            "cpu": cpu,
            "cpu_text": ("%.0f%%" % cpu) if cpu is not None else "?",
            "cores": os.cpu_count() or 0,
            "mem_total": total,
            "mem_used": used,
            "mem_pct": round(100.0 * used / total, 1) if total else 0.0,
            "mem_line": "%s / %s" % (human_size(used), human_size(total)),
            "disk_pct": root["pct"] if root else None,
            "disk_line": ("%s / %s" % (human_size(root["used"]), human_size(root["total"]))) if root else "-",
            "disk_root_pct": root.get("root_pct"),
            "disk_parts": ((root.get("parts_text") or "") + " \u00b7 root " + human_size(root.get("root_total") or 0)) if root.get("parts_text") else None,
            "temp": temp_c(),
            "uptime": human_uptime(uptime_seconds()),
            "guests_running": len(running),
            "guests_total": len(gs),
            "guest_mem": guest_mem,
            "guests_line": "%d/%d up \u00b7 %s in guests" % (len(running), len(gs), human_size(guest_mem)),
        },
        "guests": gs,
        "docker": docker_summary(),
        "nas": nas_block(),
        "updated": time.strftime("%H:%M:%S"),
    }
    return data


def payload():
    with _cache_lock:  # one collector at a time (threaded server)
        now = time.time()
        if _cache["body"] and now - _cache["at"] < CACHE_TTL:
            return _cache["body"]
        try:
            data = collect()
        except Exception as exc:  # never let a broken sensor blank the dashboard
            data = {"ok": False, "error": str(exc)[:160]}
        _cache["body"] = json.dumps(data).encode()
        _cache["at"] = now
        return _cache["body"]


class Handler(BaseHTTPRequestHandler):
    server_version = "homepage-system"

    def do_GET(self):  # noqa: N802
        if self.path.split("?")[0] not in ("/system.json", "/"):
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
    # prime the CPU counter so the very first request already has a delta
    cpu_percent()
    ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
