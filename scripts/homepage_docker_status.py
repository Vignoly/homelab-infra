#!/usr/bin/env python3
"""Docker container + image-update status for the Powerhouse homepage.

Writes /srv/homepage-status/docker.json, served read-only on 127.0.0.1:8099
and consumed by homepage's customapi widgets.

Update test: the digest the local image was pulled at (RepoDigests) versus the
digest the registry serves for that tag right now (buildx imagetools). Equal
means up to date; different means a pull would fetch new bytes. No pull, no
image churn — safe to run every 30 minutes.
"""
import concurrent.futures
import datetime as dt
import json
import os
import subprocess
import sys

OUT_DIR = "/srv/homepage-status"
OUT = os.path.join(OUT_DIR, "docker.json")
TZ = "America/New_York"


def run(args, timeout=90):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout)


def list_containers():
    r = run(["docker", "ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}"])
    out = []
    for line in r.stdout.strip().splitlines():
        parts = line.split("\t")
        if len(parts) != 4:
            continue
        name, image, state, status = parts
        out.append({"name": name, "image": image, "state": state, "status": status})
    return out


def image_ref(image):
    """docker ps reports a bare image ID when the container was created from an ID
    (vaultwarden: "4fe17f415f90"); resolve it to its repo:tag so the registry digest
    can be checked — otherwise the card reads "update unknown" forever."""
    if "/" in image or ":" in image:
        return image
    r = run(["docker", "image", "inspect", image, "--format", "{{json .RepoTags}}"])
    try:
        tags = json.loads(r.stdout.strip() or "[]")
    except json.JSONDecodeError:
        tags = []
    for t in tags:
        if t and t != "<none>:<none>":
            return t
    return image


def local_digest(image):
    r = run(["docker", "image", "inspect", image, "--format", "{{json .RepoDigests}}"])
    try:
        digests = json.loads(r.stdout.strip() or "[]")
    except json.JSONDecodeError:
        digests = []
    if digests:
        return digests[0].split("@", 1)[-1]
    r = run(["docker", "image", "inspect", image, "--format", "{{.Id}}"])
    return r.stdout.strip() or None


def remote_digest(image):
    try:
        r = run(["docker", "buildx", "imagetools", "inspect", image, "--format", "{{.Manifest.Digest}}"], timeout=60)
        return r.stdout.strip() or None
    except subprocess.TimeoutExpired:
        return None


def main():
    containers = list_containers()
    for c in containers:
        c["image"] = image_ref(c["image"])
    images = sorted({c["image"] for c in containers})
    remote = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        futs = {pool.submit(remote_digest, i): i for i in images}
        for f in concurrent.futures.as_completed(futs):
            remote[futs[f]] = f.result()

    prev = {}
    try:
        for pc in json.load(open(OUT)).get("containers", []):
            prev[pc.get("name")] = pc
    except Exception:
        prev = {}

    by_name = {}
    updates = []
    for c in containers:
        loc = local_digest(c["image"])
        rem = remote.get(c["image"])
        if loc and rem:
            update = loc != rem
        else:
            p = prev.get(c["name"]) or {}
            if rem is None and p.get("image") == c["image"] and p.get("update") is not None:
                update = p["update"]  # registry unreachable (e.g. Docker Hub 429): keep last known answer
            else:
                update = None  # unknown: registry unreachable or no local digest
        c["update"] = update
        # one human line per container, printed on its own service card
        state = c["state"]
        health = ""
        if "(healthy)" in c["status"]:
            health = " · healthy"
        elif "(unhealthy)" in c["status"]:
            health = " · UNHEALTHY"
        if update is True:
            line = f"{state}{health} · update available"
            updates.append(c["name"])
        elif update is False:
            line = f"{state}{health} · up to date"
        else:
            line = f"{state}{health} · update unknown"
        c["line"] = line
        by_name[c["name"]] = {"state": state, "health": health.strip(" ·") or None,
                             "update": update, "line": line, "image": c["image"]}

    running = sum(1 for c in containers if c["state"] == "running")
    doc = {
        "generated": dt.datetime.now(dt.timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M"),
        "generated_utc": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "summary": {
            "running": running,
            "total": len(containers),
            "updates": len(updates),
            "updates_text": (f"{len(updates)} ({', '.join(updates)})" if updates else "0 (all current)"),
            "update_names": ", ".join(updates) if updates else "none",
            "updates_word": "update" if len(updates) == 1 else "updates",
        },
        "containers": containers,
        "by_name": by_name,
    }
    os.makedirs(OUT_DIR, exist_ok=True)
    tmp = OUT + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(doc, fh, indent=1)
    os.replace(tmp, OUT)
    print(f"{running}/{len(containers)} running, {len(updates)} update(s): {', '.join(updates) or 'none'}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # keep the previous JSON instead of blanking the widget
        print(f"error: {exc}", file=sys.stderr)
        sys.exit(1)
