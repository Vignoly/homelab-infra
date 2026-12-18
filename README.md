<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/header-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/header-light.png">
  <img alt="homelab-infra — a working self-hosted lab, published as it runs" src="assets/header-light.png" width="100%">
</picture>

A self-hosted, two-machine homelab: a Proxmox VE host running 15+ containerised services behind a
private VPN, a separate TrueNAS box for bulk storage, and a small git-tracked mirror of the declared
configuration (Docker Compose stacks, dashboard config, operational scripts).

Secrets are never committed. Each stack keeps its own `.env` on the host; compose files here reference
variables (or have been sanitised to documentation addresses such as `10.0.0.x`).

## Architecture

```mermaid
flowchart LR
  subgraph LAN["Home LAN"]
    subgraph PVE["Proxmox VE — i7-7820X · 128 GB RAM · Quadro P4000 · 10.0.0.50"]
      direction TB
      ST[("Docker stacks<br/>/srv/stacks")]
      LXCS["LXCs — Hermes · job board<br/>decision model · mail · DNS · YouTube"]
      VMS["VMs — media (TubeHaus)<br/>apps (Jellyfin + Immich, GPU passthrough)"]
    end
    NAS["TrueNAS NAS — 10.0.1.23<br/>ZFS pools · snapshots · backups"]
    LANDEV["LAN clients — TV · phone · laptop"]
  end
  TS["Tailscale tailnet<br/>private access from anywhere"]
  LANDEV --- PVE
  PVE --- NAS
  PVE --- TS
```

![Dashboard — the Ember skin on gethomepage](docs/dashboard.png)

- **Hypervisor:** Proxmox VE on a bare Xeon box, 128 GB RAM, one NVIDIA Quadro P4000 passed into the
  apps VM for Jellyfin hardware transcoding (software 6.5 fps vs NVENC 92 fps on the same 4K file).
- **Guests:** LXCs for small always-on jobs (reverse proxy/search/git/DNS/mail/agents), VMs only where
  LXCs can't do it (GPU passthrough, the media host).
- **Services:** Jellyfin, Immich, Audiobookshelf, Seerr, Sonarr/Radarr/Prowlarr/Bazarr, qBittorrent
  behind a VPN exit, Nextcloud, Forgejo, Gatus, gethomepage, SearXNG, Pi-hole, mailcow, a self-hosted
  job board, a local decision model, plus a Telegram-bot agent twin.
- **Storage:** TrueNAS over the LAN, NFS/SMB mounts for the app stacks; ZFS snapshots on the NAS;
  restic backups of the tower and `vzdump` snapshots of the guests.

## Repo layout

```
stacks/      one docker-compose.yml per stack (12 stacks)
homepage/    gethomepage services, widgets and the custom CSS/JS skin
scripts/     operational helpers (system stats, container status, torrent summaries, watchdog)
docs/        dashboard screenshot
```

## What was actually checked

- Every service is verified against a **real reboot** (HTTP/health endpoint after the box comes back),
  not against `docker ps` saying "Up".
- **Gatus** probes every service endpoint on a schedule; alerts go to Telegram after 3 consecutive
  failures. Public checks use `/ping` (the *arr front pages answer 401 without a session).
- The homepage dashboard shows named service states: green (up), amber (update available), grey
  (unknown), red (not responding) — all visible at a glance.

## Lessons that came out of running it

- `docker compose restart` does not re-read changed environment variables — use `up -d`.
- A container being "Up" proves nothing; test the effect (real HTTP, real file, real exit IP).
- Unbounded Docker JSON logs filled the root filesystem once (a 2.7 GB log) — install logrotate for
  containers before you need it.
- Keep DNS off the hypervisor itself; if Pi-hole is the only resolver and it lives on the host that
  needs to boot, a bad day gets worse.
- Monitor the LAN endpoint when a service is reached over a tailnet name (MagicDNS may not resolve
  locally); otherwise the monitor shows false 500s.
- Prefer LXC for single-service boxes; VMs cost RAM and disk for the same container stack.

## Using it

Each `stacks/<name>/docker-compose.yml` is the declared shape of a stack. To run one:

```bash
mkdir -p /srv/stacks/<name>
cp stacks/<name>/docker-compose.yml /srv/stacks/<name>/
$EDITOR /srv/stacks/<name>/.env      # per-stack secrets; see the ${VARS} in the compose file
cd /srv/stacks/<name> && docker compose up -d
```

The homepage and script files contain example documentation addresses (`10.0.0.x`, `10.0.1.x`) and
generic hostnames — replace them with your own.

## Licence

MIT — see [LICENSE](LICENSE).
